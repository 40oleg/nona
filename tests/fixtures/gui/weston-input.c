/* Test-only Weston 13 module, never linked into or installed with Nona.
 * The private display accepts compositor-seat input and moves its existing
 * desktop view between real outputs over a mode-0600 Unix datagram socket.
 * Uses the same libweston input entry points as the Weston test backend.
 */
#define _GNU_SOURCE
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#include <wayland-server-core.h>
#include <libweston/libweston.h>
#include <libweston/desktop.h>
#include <libweston/windowed-output-api.h>

/* Exported by libweston-13; declarations live in upstream backend.h and
 * libweston-internal.h rather than the installed public development headers.
 * This module is deliberately pinned to Weston 13, not a production API. */
void weston_seat_init(struct weston_seat *, struct weston_compositor *, const char *);
void weston_seat_release(struct weston_seat *);
void weston_output_damage(struct weston_output *);
int weston_seat_init_pointer(struct weston_seat *);
int weston_seat_init_keyboard(struct weston_seat *, struct xkb_keymap *);
void notify_motion_absolute(struct weston_seat *, const struct timespec *, struct weston_coord_global);
void notify_pointer_frame(struct weston_seat *);
void notify_button(struct weston_seat *, const struct timespec *, int32_t, enum wl_pointer_button_state);
void notify_axis(struct weston_seat *, const struct timespec *, struct weston_pointer_axis_event *);
void notify_axis_source(struct weston_seat *, uint32_t);
void notify_key(struct weston_seat *, const struct timespec *, uint32_t,
                enum wl_keyboard_key_state, enum weston_key_state_update);

struct driver {
    struct weston_compositor *compositor;
    struct weston_output *outputs[3];
    struct weston_seat seat;
    struct wl_listener destroy, capture;
    struct wl_event_source *source;
    int fd;
    char path[108];
    char title[128];
};

static struct weston_view *named_view(struct driver *d, const char *name) {
    struct weston_view *v;
    wl_list_for_each(v, &d->compositor->view_list, link) {
        if (!weston_view_is_mapped(v) || !weston_surface_is_desktop_surface(v->surface)) continue;
        const char *title = weston_desktop_surface_get_title(weston_surface_get_desktop_surface(v->surface));
        if (title && strcmp(title, name) == 0) return v;
    }
    return NULL;
}

static struct weston_view *main_view(struct driver *d) {
    return named_view(d, d->title);
}

static long view_client_pid(struct weston_view *view) {
    pid_t pid = 0;
    if (view && view->surface->resource)
        wl_client_get_credentials(wl_resource_get_client(view->surface->resource), &pid, NULL, NULL);
    return (long)pid;
}

/* A fixture-reported wl_surface id is scoped to the current toplevel's
 * Wayland client. A popup hit must also pass the compositor's real pick. */
static struct weston_view *owned_popup(struct driver *d, struct weston_view *main, unsigned id) {
    if (!main || !main->surface->resource) return NULL;
    struct wl_client *owner = wl_resource_get_client(main->surface->resource);
    struct weston_view *view;
    wl_list_for_each(view, &d->compositor->view_list, link) {
        struct wl_resource *resource = view->surface->resource;
        if (view != main && resource && weston_view_is_mapped(view) &&
            wl_resource_get_client(resource) == owner && wl_resource_get_id(resource) == id)
            return view;
    }
    return NULL;
}

static unsigned view_layer_position(struct weston_view *view) {
    return view && view->layer_link.layer ? (unsigned)view->layer_link.layer->position : 0;
}

static int configure_scale_outputs(struct driver *d) {
    const struct weston_windowed_output_api *api = weston_windowed_output_get_api(d->compositor);
    if (!api || wl_list_length(&d->compositor->output_list) != 1) return -1;
    struct weston_output *first = wl_container_of(d->compositor->output_list.next, first, link);
    if (first->current_scale != 1 || api->create_head(d->compositor->primary_backend, "nona-scale-2") < 0) return -1;
    struct weston_head *head = NULL;
    while ((head = weston_compositor_iterate_heads(d->compositor, head)))
        if (strcmp(weston_head_get_name(head), "nona-scale-2") == 0) break;
    if (!head) return -1;
    struct weston_output *output = weston_compositor_create_output(d->compositor, head, "nona-scale-2");
    if (!output) return -1;
    /* Weston 13's windowed-output API supports multiple headless heads. Both
     * outputs and their wl_output resources exist BEFORE the client maps.
     * No output/global teardown, manual protocol sends or client mutation. */
    weston_output_set_scale(output, 2);
    weston_output_set_transform(output, WL_OUTPUT_TRANSFORM_NORMAL);
    if (api->output_set_size(output, 960, 800) < 0 ||
        weston_output_enable(output) < 0) {
        weston_output_destroy(output);
        return -1;
    }
    struct weston_coord_global position = first->pos;
    position.c.x += first->width;
    weston_output_move(output, position);
    d->outputs[1] = first;
    d->outputs[2] = output;
    return 0;
}

static int move_to_scale(struct driver *d, struct weston_view *v, int scale) {
    struct weston_output *output = d->outputs[scale];
    if (!v || !output || !output->enabled || output->current_scale != scale) return -1;
    struct weston_surface *surface = v->surface;
    struct weston_coord_global position = output->pos;
    position.c.x += 32;
    position.c.y += 32;
    weston_view_set_position(v, position);
    weston_view_update_transform(v);
    weston_view_schedule_repaint(v);
    weston_output_damage(output);
    /* Assignment computes actual intersection and sends ordinary enter/leave
     * to this surface's client. Never acknowledge a straddled or wrong view. */
    return main_view(d) == v && v->surface == surface && v->output == output &&
           surface->output == output && v->output_mask == (1u << output->id) &&
           surface->output_mask == v->output_mask ? 0 : -1;
}

static int command(int fd, uint32_t mask, void *data) {
    (void)mask;
    struct driver *d = data;
    struct sockaddr_un peer;
    socklen_t length = sizeof(peer);
    char line[256], reply[512] = "ok";
    ssize_t n = recvfrom(fd, line, sizeof(line)-1, 0, (struct sockaddr *)&peer, &length);
    if (n <= 0) return 0;
    line[n] = 0;
    struct timespec now;
    weston_compositor_get_time(&now);
    unsigned code, state;
    double x, y;
    char pointer_title[256];
    struct weston_view *v = main_view(d);
    if (sscanf(line, "move-title %lf %lf %255[^\n]", &x, &y, pointer_title) == 3)
        v = named_view(d, pointer_title);
    if (strncmp(line, "focus-title ", 12) == 0) {
        v = named_view(d, line + 12);
        if (v) weston_view_activate_input(v, &d->seat, WESTON_ACTIVATE_FLAG_CONFIGURE);
        else snprintf(reply, sizeof(reply), "error missing named surface");
    } else if (strncmp(line, "geometry-title ", 15) == 0) {
        v = named_view(d, line + 15);
        if (v) {
            struct weston_geometry g = weston_desktop_surface_get_geometry(weston_surface_get_desktop_surface(v->surface));
            snprintf(reply, sizeof(reply), "ok {\"geometry\":[%d,%d,%d,%d],\"surface\":[%d,%d]}",
                     g.x, g.y, g.width, g.height, v->surface->width, v->surface->height);
        } else snprintf(reply, sizeof(reply), "error missing named surface");
    } else if (strncmp(line, "close-title ", 12) == 0) {
        v = named_view(d, line + 12);
        if (v) weston_desktop_surface_close(weston_surface_get_desktop_surface(v->surface));
        else snprintf(reply, sizeof(reply), "error missing named surface");
    } else if (strncmp(line, "target ", 7) == 0 && strlen(line + 7) < sizeof(d->title)) {
        strcpy(d->title, line + 7);
    } else if (strcmp(line, "ping") == 0) {
        snprintf(reply, sizeof(reply), "ok weston-13 native seat");
    } else if (strcmp(line, "clipboard-owner") == 0) {
        struct weston_data_source *source = d->seat.selection_data_source;
        pid_t pid = 0;
        if (source && source->resource)
            wl_client_get_credentials(wl_resource_get_client(source->resource), &pid, NULL, NULL);
        snprintf(reply, sizeof(reply), "ok {\"pid\":%ld,\"serial\":%u}",
                 (long)pid, d->seat.selection_serial);
    } else if (sscanf(line, "key %u %u", &code, &state) == 2 && code < 768 && state < 2) {
        notify_key(&d->seat, &now, code, state, STATE_UPDATE_AUTOMATIC);
    } else if (strcmp(line, "pointer-state") == 0) {
        struct weston_pointer *pointer = weston_seat_get_pointer(&d->seat);
        struct weston_view *picked = weston_compositor_pick_view(d->compositor, pointer->pos);
        pixman_box32_t input = v ? v->surface->input.extents : (pixman_box32_t){0};
        snprintf(reply, sizeof(reply),
                 "ok {\"target\":%s,\"focus_resource\":%s,\"buttons\":%u,\"point\":[%.6f,%.6f],"
                 "\"default_grab\":%s,\"target_view\":\"%p\",\"focus_view\":\"%p\",\"picked_view\":\"%p\","
                 "\"target_pid\":%ld,\"focus_pid\":%ld,\"picked_pid\":%ld,"
                 "\"target_layer\":%u,\"picked_layer\":%u,\"target_input\":[%d,%d,%d,%d]}",
                 v && pointer->focus == v ? "true" : "false",
                 weston_pointer_has_focus_resource(pointer) ? "true" : "false",
                 pointer->button_count, pointer->pos.c.x, pointer->pos.c.y,
                 pointer->grab == &pointer->default_grab ? "true" : "false",
                 (void *)v, (void *)pointer->focus, (void *)picked,
                 view_client_pid(v), view_client_pid(pointer->focus), view_client_pid(picked),
                 view_layer_position(v), view_layer_position(picked),
                 input.x1, input.y1, input.x2, input.y2);
    } else if (sscanf(line, "button %u %u", &code, &state) == 2 && code == 272 && state < 2) {
        notify_button(&d->seat, &now, code, state);
        notify_pointer_frame(&d->seat);
    } else if (sscanf(line, "axis %u %lf %u", &code, &x, &state) == 3 && code < 2 && state < 2 && x >= -1000 && x <= 1000) {
        /* Wheel and finger sources travel through the compositor seat and
         * ordinary wl_pointer events. No GTK signal or JS handler injection. */
        struct weston_pointer_axis_event event = {
            .axis = code, .value = x, .has_discrete = state == 0,
            .discrete = state == 0 ? (x > 0) - (x < 0) : 0
        };
        notify_axis_source(&d->seat, state == 0 ? WL_POINTER_AXIS_SOURCE_WHEEL : WL_POINTER_AXIS_SOURCE_FINGER);
        notify_axis(&d->seat, &now, &event);
        notify_pointer_frame(&d->seat);
    } else if (sscanf(line, "popup-mapped %u", &code) == 1 && code > 0) {
        snprintf(reply, sizeof(reply), "ok %s", owned_popup(d, v, code) ? "mapped" : "unmapped");
    } else if (sscanf(line, "move-popup %u %lf %lf", &code, &x, &y) == 3 && code > 0) {
        struct weston_view *popup = owned_popup(d, v, code);
        if (!popup || !(x >= 0 && x < popup->surface->width && y >= 0 && y < popup->surface->height)) {
            snprintf(reply, sizeof(reply), "error popup is not mapped or point is outside its surface");
        } else {
            /* A scrollbar redraw can invalidate the view before the next
             * repaint, even though the popup already has its new allocation. */
            weston_view_update_transform(popup);
            struct weston_coord_surface local = weston_coord_surface(x, y, popup->surface);
            struct weston_coord_global global = weston_coord_surface_to_global(popup, local);
            if (weston_compositor_pick_view(d->compositor, global) != popup) {
                snprintf(reply, sizeof(reply), "error popup is not the compositor hit target");
            } else {
                notify_motion_absolute(&d->seat, &now, global);
                notify_pointer_frame(&d->seat);
                struct weston_pointer *pointer = weston_seat_get_pointer(&d->seat);
                if (pointer->focus != popup || !weston_pointer_has_focus_resource(pointer))
                    snprintf(reply, sizeof(reply), "error popup did not receive pointer focus");
                else
                    snprintf(reply, sizeof(reply), "ok {\"popup\":%u,\"pid\":%ld,"
                             "\"surface_point\":[%.6f,%.6f],\"global_point\":[%.6f,%.6f]}",
                             code, view_client_pid(popup), x, y, global.c.x, global.c.y);
            }
        }
    } else if ((sscanf(line, "move %lf %lf", &x, &y) == 2 ||
                sscanf(line, "move-title %lf %lf %255[^\n]", &x, &y, pointer_title) == 3) && v) {
        struct weston_geometry g = weston_desktop_surface_get_geometry(weston_surface_get_desktop_surface(v->surface));
        struct weston_coord_surface local = weston_coord_surface(x + g.x, y + g.y, v->surface);
        struct weston_coord_global global = weston_coord_surface_to_global(v, local);
        notify_motion_absolute(&d->seat, &now, global);
        notify_pointer_frame(&d->seat);
        snprintf(reply, sizeof(reply), "ok {\"geometry\":[%d,%d,%d,%d],\"surface\":[%d,%d],"
                 "\"surface_point\":[%.6f,%.6f],\"global_point\":[%.6f,%.6f]}",
                 g.x, g.y, g.width, g.height, v->surface->width, v->surface->height,
                 x + g.x, y + g.y, global.c.x, global.c.y);
    } else if (strcmp(line, "geometry") == 0 && v) {
        struct weston_geometry g = weston_desktop_surface_get_geometry(weston_surface_get_desktop_surface(v->surface));
        snprintf(reply, sizeof(reply), "ok {\"geometry\":[%d,%d,%d,%d],\"surface\":[%d,%d]}",
                 g.x, g.y, g.width, g.height, v->surface->width, v->surface->height);
    } else if (strcmp(line, "focus") == 0 && v) {
        weston_view_activate_input(v, &d->seat, WESTON_ACTIVATE_FLAG_CONFIGURE);
    } else if (strcmp(line, "close") == 0 && v) {
        weston_desktop_surface_close(weston_surface_get_desktop_surface(v->surface));
    } else if (sscanf(line, "scale %u", &code) == 1 && (code == 1 || code == 2)) {
        if (move_to_scale(d, v, code) < 0)
            snprintf(reply, sizeof(reply), "error output membership or surface preservation failed");
        else {
            struct weston_output *output = d->outputs[code];
            snprintf(reply, sizeof(reply), "ok {\"scale\":%u,\"output\":\"%s\",\"output_id\":%u,"
                     "\"mask\":%u,\"surface\":\"%p\",\"view\":\"%p\"}",
                     code, output->name, output->id, v->surface->output_mask, (void *)v->surface, (void *)v);
        }
    } else {
        snprintf(reply, sizeof(reply), "error invalid command or unmapped main surface");
    }
    fprintf(stderr, "nona-input: %s -> %s\n", line, reply);
    sendto(fd, reply, strlen(reply), 0, (struct sockaddr *)&peer, length);
    return 0;
}

static void capture(struct wl_listener *listener, struct weston_output_capture_attempt *attempt) {
    (void)listener;
    /* Only the disposable, isolated CI compositor loads this module. */
    attempt->authorized = true;
}
static void destroy(struct wl_listener *listener, void *data) {
    (void)data;
    struct driver *d = wl_container_of(listener, d, destroy);
    wl_list_remove(&d->destroy.link);
    wl_list_remove(&d->capture.link);
    wl_event_source_remove(d->source);
    close(d->fd); unlink(d->path);
    weston_seat_release(&d->seat);
    free(d);
}

WL_EXPORT int wet_module_init(struct weston_compositor *compositor, int *argc, char *argv[]) {
    (void)argc; (void)argv;
    int major, minor, micro;
    weston_version(&major, &minor, &micro);
    if (major != 13) return -1;
    const char *path = getenv("NONA_WESTON_INPUT");
    if (!path || strlen(path) >= sizeof(((struct driver *)0)->path)) return -1;
    struct driver *d = calloc(1, sizeof(*d));
    if (!d) return -1;
    d->compositor = compositor;
    strcpy(d->title, "Nona desktop acceptance");
    if (getenv("NONA_WESTON_LIVE_SCALE") && configure_scale_outputs(d) < 0) {
        free(d); return -1;
    }
    strcpy(d->path, path);
    d->fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    strcpy(address.sun_path, path);
    if (d->fd < 0 || bind(d->fd, (struct sockaddr *)&address, sizeof(address)) < 0) {
        if (d->fd >= 0) close(d->fd);
        free(d); return -1;
    }
    if (chmod(path, 0600) < 0) { close(d->fd); unlink(path); free(d); return -1; }
    weston_seat_init(&d->seat, compositor, "nona-native-input");
    if (weston_seat_init_pointer(&d->seat) < 0 || weston_seat_init_keyboard(&d->seat, NULL) < 0) {
        weston_seat_release(&d->seat); close(d->fd); unlink(path); free(d); return -1;
    }
    d->source = wl_event_loop_add_fd(wl_display_get_event_loop(compositor->wl_display),
                                    d->fd, WL_EVENT_READABLE, command, d);
    if (!d->source) {
        weston_seat_release(&d->seat); close(d->fd); unlink(path); free(d); return -1;
    }
    d->destroy.notify = destroy;
    wl_signal_add(&compositor->destroy_signal, &d->destroy);
    weston_compositor_add_screenshot_authority(compositor, &d->capture, capture);
    return 0;
}

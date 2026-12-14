"""Real pointer/key/AT-SPI acceptance; launched by desktop.py on its private display.

No accessibility action, application handler invocation or fabricated input is
accepted as physical interaction. Every failure preserves raw receipts.
"""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import time
import traceback
from types import SimpleNamespace

import pyatspi
from desktop import run, weston, physical_keys, stop_group
from desktop_accessibility import Trace, desktop, find, assert_text, write_snapshot, x11_point, x11_click, budget, wait as desktop_wait
from desktop_receipts import observed_surface, live_scale_transition
from interaction_receipts import assert_released_drag, captured_drag, cancelled


def observe(app, check, description, seconds=12):
    # Dispatch AT-SPI registration/cache/removal signals and share the outer
    # observation's RPC deadline instead of polling a stale client registry.
    return desktop_wait(check, description=description, seconds=seconds, process=app)


def wait_for_reopen(wait, seen, after, *, forced_gc):
    started = wait(lambda: seen("reopen-start", after=after), "reopen shortcut delivery")
    # The physical key keeps the ordinary input deadline. Rebuilding a fresh
    # Pango/GTK scene under forced GC can outlast that deadline.
    return wait(lambda: seen("reopened", after=started["seq"]), "reopened",
                seconds=30 if forced_gc else 12)


def aim_wayland_splitter(weston, point, scale, last_sequence, wait, replies):
    command = "move %f %f" % tuple(point)
    before = last_sequence()
    replies.extend([weston(command), weston("pointer-state")])
    routing = json.loads(replies[-1].removeprefix("ok "))
    if routing["target"]:
        return before

    # Weston can present a different client over the remapped view.
    # Ask the compositor to place and focus this view, then retry actual
    # motion as the desktop updates. Keep all compositor receipts.
    assert routing["buttons"] == 0, "cannot reposition while a button is held"
    replies.extend([weston("scale %d" % scale), weston("focus")])
    approach = "move %f %f" % (point[0] - 24, point[1])
    next_attempt = time.monotonic() + 0.2

    def retry():
        nonlocal next_attempt
        now = time.monotonic()
        if now < next_attempt:
            return None
        next_attempt = now + 0.2
        replies.append(weston(approach))
        after = last_sequence()
        replies.extend([weston(command), weston("pointer-state")])
        routed = json.loads(replies[-1].removeprefix("ok "))
        if routed["target"] or (routed.get("target_pid", 0) > 0 and
                                routed["target_pid"] == routed.get("focus_pid")):
            return after
        return None

    return wait(retry, "compositor routes the physical pointer to Nona", seconds=6)

def matching_scene_hover(events, after, point, origin):
    x, y = point[0] - origin["x"], point[1] - origin["y"]
    return next((e for e in events if e["seq"] > after and e["type"] in ("pointerenter", "pointermove")
                 and abs(e["x"] - x) <= 3 and abs(e["y"] - y) <= 3), None)


def scene_extents(node, expected, origin, scale, observations, stage):
    # Query the actual AT-SPI Component allocation, not the scene packet or a
    # requested GTK minimum. WINDOW_COORDS are logical at either device scale.
    b = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
    actual = [b.x-origin["x"], b.y-origin["y"], b.width, b.height]
    observations.append(dict(stage=stage, name=node.name, scale=scale,
                             window_extents=[b.x,b.y,b.width,b.height],
                             origin=origin, expected=expected, actual=actual))
    return actual == expected


def pointer_x11(window, point, bounds, action, inputs, *, pid):
    geometry = dict(line.split("=",1) for line in run(["xdotool","getwindowgeometry","--shell",window],capture_output=True,text=True).stdout.splitlines())
    # x11_point maps the centre of a positive logical rectangle. This tiny
    # rectangle preserves the requested point, including fractional centres.
    probe = SimpleNamespace(x=point[0]-.5,y=point[1]-.5,width=1,height=1)
    device = x11_point(probe,bounds,SimpleNamespace(width=int(geometry["WIDTH"]),height=int(geometry["HEIGHT"])))
    run(["xdotool","windowfocus","--sync",window])
    receipt = x11_click(window,device,geometry,run,pid=pid,title="Nona scene interaction",action=action)
    inputs.append(dict(transport="XTest",action=action,point=point,device=device,geometry=geometry,verification=receipt))


def drive(args):
    output = Path(args.output).resolve()
    root = desktop(pyatspi)
    trace = Trace(output / "interaction-accessibility.jsonl")
    inputs, observations, receipts = [], [], []
    with (output / "application.stdout.txt").open("w") as stdout, (output / "application.stderr.txt").open("w") as stderr:
        app = subprocess.Popen([str(Path(args.binary).resolve())], stdout=stdout, stderr=stderr, start_new_session=True)
        (output / "application.pid").write_text(str(app.pid))
        try:
            def events():
                result = []
                for line in (output / "application.stdout.txt").read_text().splitlines():
                    try: result.append(json.loads(line))
                    except ValueError: pass
                return result

            def wait(check, description, seconds=12):
                return observe(app, check, description, seconds)

            def seen(kind, *, after=0, **fields):
                return next((e for e in reversed(events()) if e["type"] == kind and e["seq"] > after
                             and all(e.get(k) == v for k,v in fields.items())), None)

            def accessible(name, role=None):
                return wait(lambda: find(root,name,role,pid=app.pid,trace=trace), "AT-SPI " + (name or role))

            def absent(name, role=None):
                return find(root,name,role,pid=app.pid,trace=trace) is None

            ready = wait(lambda: seen("ready"), "startup", 90)
            assert ready["pid"] == app.pid and ready["deadlineMs"] == args.deadline_ms, "scene application deadline mismatch"
            wait(lambda: any(observed_surface(e,args.backend) and e["scaleFactor"] == args.scale for e in events()), "mapped scale")

            def compositor_geometry():
                try:
                    return weston("geometry")
                except AssertionError as error:
                    if str(error) != "error invalid command or unmapped main surface":
                        raise
                    return None

            if args.backend == "wayland":
                target = weston("target Nona scene interaction")
                geometry = wait(compositor_geometry, "scene compositor view")
                inputs.append(dict(transport="weston-seat", target=target, geometry=geometry,
                                   focus=weston("focus")))

            def wid():
                return run(["xdotool","search","--onlyvisible","--pid",str(app.pid),"--name","Nona scene interaction"],capture_output=True,text=True).stdout.strip().splitlines()[-1]

            def key(*names):
                if args.backend == "x11": run(["xdotool","windowfocus","--sync",wid()])
                physical_keys(args.backend,names,run,weston,inputs)

            def reset(after, description):
                def after_event(kind, seq):
                    event = seen(kind)
                    return event if event is not None and event["seq"] > seq else None
                key("ctrl", "4")
                started = wait(lambda: after_event("reset-start", after), description + " start")
                completed = wait(lambda: after_event("reset", started["seq"]), description,
                                 seconds=30 if args.forced_gc else 12)
                prior_frame = completed["priorFrame"]
                if prior_frame is not None:
                    wait(lambda: any(observed_surface(e, "wayland") and e["seq"] > completed["seq"]
                                     and e["frame"] > prior_frame for e in events()),
                         description + " presented scene")

            def pointer(point, action="move", *, splitter=False):
                frame = accessible("Nona scene interaction", "frame")
                bounds = frame.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                if args.backend == "wayland":
                    wait(compositor_geometry, "scene compositor pointer target")
                    replies = []
                    inputs.append(dict(transport="weston-seat",action=action,point=point,replies=replies))
                    if splitter:
                        with budget(12):
                            surface = wait(measured_surface, "mapped splitter canvas")
                            before = aim_wayland_splitter(
                                weston, point, surface["scaleFactor"], lambda: events()[-1]["seq"],
                                wait, replies)
                            surface = wait(measured_surface, "splitter canvas after pointer routing")
                            wait(lambda: matching_scene_hover(events(), before, point, surface["origin"]),
                                 "physical hover over splitter")
                    else:
                        replies.append(weston("move %f %f" % tuple(point)))
                    if action != "move": replies.append(weston("button 272 %d" % (action == "down")))
                else:
                    pointer_x11(wid(),point,bounds,action,inputs,pid=app.pid)

            def click(name):
                node = accessible(name)
                assert node.getState().contains(pyatspi.STATE_SHOWING), name
                b = node.queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                point = [b.x+b.width/2,b.y+b.height/2]
                pointer(point,"down"); pointer(point,"up")

            def snapshot(stage):
                return write_snapshot(output/(stage+".json"),accessible("Nona scene interaction","frame"),pyatspi.WINDOW_COORDS,pid=app.pid,trace=trace)

            def passive(name, role, text=None, selected=None):
                node = accessible(name,role)
                state = node.getState()
                subject = name or role
                assert not state.contains(pyatspi.STATE_FOCUSABLE), subject + " added a Tab stop"
                if text is not None: assert_text(node,text,observations,subject)
                if selected is not None:
                    assert state.contains(pyatspi.STATE_SELECTABLE), name
                    assert state.contains(pyatspi.STATE_SELECTED) == selected, name
                observations.append(dict(name=name,role=node.getRoleName(),selected=selected))
                return node

            def measured_surface():
                return next((e for e in reversed(events()) if observed_surface(e, args.backend)
                             and e.get("origin")), None)

            def clipped_peers(scroll_y, stage):
                cases = [("Tiny multiline", [300,20,1,1], "Tiny\n尾 🐈")]
                if scroll_y < 40:
                    cases.append(("Scrolled first", [300,100,64,min(20,40-scroll_y)], "First line\nПривет 🐈\nLast"))
                if scroll_y > 20:
                    cases.append(("Scrolled second", [300,100+max(0,40-scroll_y),64,min(20,scroll_y-20)], "Second line\n第二行\nTail 🐈"))
                for name, expected, text in cases:
                    def matches():
                        surface = measured_surface()
                        node = find(root,name,pid=app.pid)
                        return surface is not None and node is not None and scene_extents(node,expected,surface["origin"],surface["scaleFactor"],observations,stage)
                    wait(matches, "clipped AT-SPI GetExtents " + name)
                    passive(name,"label",text)
                for name, hidden in [("Scrolled first",scroll_y >= 40),("Scrolled second",scroll_y <= 20)]:
                    if hidden: wait(lambda: absent(name), "fully clipped peer removed: " + name)

            def overflowing_peers(stage):
                for name, role, expected, text, selected in [
                    # GTK's GROUP is published as the AT-SPI panel role.
                    ("Overflow group", "panel", [400,160,10,10], None, None),
                    ("Group overflow", "label", [450,160,100,20], "Group overflow", None),
                    ("Overflow listbox", "list box", [380,190,10,10], None, None),
                    ("Option overflow", "option pane", [430,190,100,20], "Option overflow", True),
                ]:
                    def matches():
                        surface = measured_surface()
                        node = find(root,name,role,pid=app.pid)
                        return surface is not None and node is not None and scene_extents(node,expected,surface["origin"],surface["scaleFactor"],observations,stage)
                    wait(matches, "overflowing AT-SPI GetExtents " + name)
                    passive(name,role,text,selected)

            # GTK 4.14 suppresses the accessible name of a status. Its
            # status-bar role and Unicode Text still identify the content.
            passive("","status bar","Ready\nПривет 🐈")
            passive("Pointer panel","label","Pointer panel")
            passive("Synthetic launcher","heading","Synthetic launcher")
            passive("Profile icon","image")
            passive("Local profile","option pane","Local profile",True)
            accessible("Profiles","list box")
            initial = snapshot("initial-accessibility")
            assert sum(n["role"] == "status bar" for n in initial["tree"]) == 1, "duplicate status peer"
            # Exactly one semantic button, including its decorative image/label.
            accessible("Launch application","push button")
            assert len([n for n in initial["tree"] if n["name"] == "Launch application"]) == 1, "duplicate composite announcement"
            clipped_peers(30,"initial clip")
            overflowing_peers("initial overflow")
            for scroll_y in [39,40,0,30]:
                key("ctrl","7")
                wait(lambda: seen("clip-scroll",scrollY=scroll_y), "scroll clip " + str(scroll_y))
                clipped_peers(scroll_y,"scroll " + str(scroll_y))

            def drag():
                b = accessible("Panel splitter").queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                start = [b.x+b.width/2,b.y+b.height/2]
                after = events()[-1]["seq"]
                pointer(start,"down",splitter=True)
                wait(lambda: any(e["type"] == "pointerdown" and e["seq"] > after for e in events()),"splitter press")
                destination = [500,start[1]+50]
                pointer(destination)
                wait(lambda: any(e["type"] == "pointermove" and e["seq"] > after and e["x"] > 450 for e in events()),"outside motion")
                pointer(destination,"up")
                origin = next(e["origin"] for e in reversed(events()) if e["type"] == "surface")
                logical = [destination[0]-origin["x"],destination[1]-origin["y"]]
                released = wait(lambda: captured_drag(events(),after,logical),"captured release")
                receipts.append(released)
                after_up = events()[-1]["seq"]
                pointer([50,210])
                # A delivered shortcut fences the preceding physical move.
                reset(after_up, "reset fence")
                assert_released_drag(events(), released)

            drag()
            for number,marker in [("1","shown"),("2","detached"),("3","reopened")]:
                click_node = accessible("Panel splitter").queryComponent().getExtents(pyatspi.WINDOW_COORDS)
                point = [click_node.x+click_node.width/2,click_node.y+click_node.height/2]
                after = events()[-1]["seq"]
                pointer(point,"down",splitter=True)
                down = wait(lambda: next((e for e in events() if e["type"] == "pointerdown" and e["seq"] > after), None), "capture before " + marker)
                # A remapped window can send a fresh hover when the pointer is
                # still over the splitter. Move the held pointer beyond its
                # vertical bounds first, and prove capture follows it there.
                departure = [500, click_node.y + click_node.height + 32]
                origin = next(e["origin"] for e in reversed(events()) if e["type"] == "surface")
                logical = [departure[0]-origin["x"],departure[1]-origin["y"]]
                pointer(departure)
                wait(lambda: any(e["type"] == "pointermove" and e["seq"] > down["seq"] and
                                 abs(e["x"]-logical[0]) <= 3 and abs(e["y"]-logical[1]) <= 3
                                 for e in events()), "captured departure before " + marker)
                key("ctrl",number)
                if marker == "reopened":
                    completed = wait_for_reopen(wait, seen, down["seq"], forced_gc=args.forced_gc)
                elif marker == "detached":
                    started = wait(lambda: seen("detach-start", after=down["seq"]), "detach shortcut delivery")
                    completed = wait(lambda: seen(marker, after=started["seq"]), marker,
                                     seconds=30 if args.forced_gc else 12)
                else:
                    completed = wait(lambda: seen(marker, after=down["seq"]),marker)
                wait(lambda: any(observed_surface(e,args.backend) and e["seq"] > completed["seq"] for e in events()), "mapped after " + marker)
                outside = [530, departure[1] + 20]
                pointer(outside); pointer(outside,"up")
                reset(completed["seq"], "cancellation fence")
                receipts.append(cancelled(events(),after,marker))
                drag()  # cancellation must allow a new physical acquisition

            if args.live_scale:
                baseline = next(e for e in reversed(events()) if observed_surface(e,"wayland"))
                inputs.append(dict(action="scale",reply=weston("scale 2")))
                wait(lambda: any(observed_surface(e,"wayland") and e["seq"] > baseline["seq"] and e["scaleFactor"] == 2 for e in events()),"first scaled presentation")
                key("ctrl","4")  # ordinary physical input requests another scene/frame
                receipts.append(wait(lambda: live_scale_transition(events(),baseline,baseline["seq"]),"same-surface live scale 1 -> 2"))
                passive("","status bar","Ready\nПривет 🐈")
                clipped_peers(30,"live scale clip")
                overflowing_peers("live scale overflow")
                drag()

            click("Launch application")
            wait(lambda: seen("activate",actions=1),"pointer activation")
            passive("","status bar","Launched\n第二行 🐈")
            clipped_peers(30,"updated scene clip")
            overflowing_peers("updated scene overflow")
            passive("Local profile inactive","option pane","Local profile",False)
            key("Return"); wait(lambda: seen("activate",actions=2) and seen("rollback"),"Return and native rollback")
            passive("","status bar","Launched\n第二行 🐈")
            rollback = snapshot("rollback-accessibility")
            assert sum(n["role"] == "status bar" for n in rollback["tree"]) == 1, "failed status candidate leaked"
            key("space"); wait(lambda: seen("activate",actions=3),"Space activation")
            wait(lambda: absent("","status bar") and absent("Profiles") and absent("Local profile inactive"),"detached peers removed")
            detached = snapshot("detached-accessibility")
            assert not any(n["role"] == "status bar" or n["name"] in {"Profiles","Local profile inactive"}
                           for n in detached["tree"]), "detached peers remain in live tree"
            click("Profile name")
            for keys,name in [(('Tab',),'button'),(('Tab',),'toggle'),(('shift','Tab'),'button'),(('shift','Tab'),'entry')]:
                after = events()[-1]["seq"]; key(*keys)
                wait(lambda: seen("focus",name=name) and seen("focus",name=name)["seq"] > after,"Tab " + name)
            snapshot("updated-accessibility")
            click("Finish")
            assert app.wait(timeout=8) == 0, "application failed"
            assert len([e for e in events() if e["type"] == "activate"]) == 3, "duplicate activation"
            with budget(8): assert find(root,"Nona scene interaction",pid=app.pid) is None, "disposed tree remains"
            (output/"PASS.json").write_text(json.dumps(dict(backend=args.backend,scale=args.scale,live_scale=args.live_scale,receipt_count=len(receipts))))
        except BaseException:
            (output/"FAIL.txt").write_text(traceback.format_exc())
            raise
        finally:
            (output/"input.json").write_text(json.dumps(inputs,indent=2))
            (output/"accessibility.json").write_text(json.dumps(observations,ensure_ascii=False,indent=2))
            (output/"interaction.json").write_text(json.dumps(receipts,indent=2))
            stop_group(app.pid,app)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode",choices=["drive"])
    parser.add_argument("--backend",choices=["x11","wayland"],required=True)
    parser.add_argument("--scale",type=int,choices=[1,2],required=True)
    parser.add_argument("--binary",required=True)
    parser.add_argument("--output",required=True)
    parser.add_argument("--live-scale",action="store_true")
    args = parser.parse_args()
    assert os.environ.get("NONA_GUI_ACCEPTANCE") == "1", "requires desktop.py owned display"
    args.deadline_ms = int(os.environ["NONA_GUI_SCENE_DEADLINE_MS"])
    assert args.deadline_ms in (180000, 480000), "unrecognized scene deadline"
    args.forced_gc = args.deadline_ms == 480000
    def timeout(*_): raise TimeoutError("interaction driver deadline")
    signal.signal(signal.SIGTERM,timeout)
    signal.signal(signal.SIGALRM,timeout)
    signal.alarm(args.deadline_ms//1000 + 60)
    drive(args)

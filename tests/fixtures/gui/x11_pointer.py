"""One live pointer path on the fixture's private Xvfb display.

Invoked in a short subprocess by x11_click; never injects input.
"""
from contextlib import closing
import json
import sys

from Xlib import X, display


def geometry(connection, wid):
    client = connection.create_resource_object("window", wid)
    size = client.get_geometry()
    root = size.root
    # Translate the client's origin, not GetGeometry's parent-relative x/y.
    origin = root.translate_coords(client, 0, 0)
    assert origin.same_screen, "client and root are on different screens"
    return dict(WINDOW=wid, X=origin.x, Y=origin.y, WIDTH=size.width, HEIGHT=size.height,
                SCREEN=next(i for i in range(connection.screen_count())
                            if connection.screen(i).root.id == root.id))


def observe(screen, wid):
    with closing(display.Display()) as connection:
        root = connection.screen(screen).root
        pointer = root.query_pointer()
        result = dict(screen=next(i for i in range(connection.screen_count())
                                  if connection.screen(i).root.id == pointer.root.id),
                      point=[pointer.root_x, pointer.root_y], root=pointer.root.id,
                      child=pointer.child.id if pointer.child else 0,
                      same_screen=bool(pointer.same_screen), path=[root.id] if pointer.same_screen else [])
        client = connection.create_resource_object("window", wid)
        local = client.query_pointer()
        result.update(client_geometry=geometry(connection, wid), window_point=[local.win_x, local.win_y])
        assert (local.same_screen == pointer.same_screen and local.root.id == pointer.root.id
                and [local.root_x, local.root_y] == result["point"]), "pointer changed during client observation"
        try:
            while pointer.same_screen and pointer.child:
                child = pointer.child
                assert child.get_attributes().map_state == X.IsViewable, "pointer child is not mapped"
                result["path"].append(child.id)
                pointer = child.query_pointer()
                assert (pointer.same_screen and pointer.root.id == result["root"]
                        and [pointer.root_x, pointer.root_y] == result["point"]), "pointer changed during observation"
        except Exception as error:
            result["error"] = str(error)
        return result


if __name__ == "__main__":
    if sys.argv[1] == "geometry":
        with closing(display.Display()) as connection:
            result = geometry(connection, int(sys.argv[2]))
    else:
        result = observe(int(sys.argv[1]), int(sys.argv[2]))
    print(json.dumps(result))

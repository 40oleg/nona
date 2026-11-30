"""One live pointer path on the fixture's private Xvfb display.

Invoked in a short subprocess by x11_click; never injects input.
"""
from contextlib import closing
import json
import sys

from Xlib import X, display


def observe(screen):
    with closing(display.Display()) as connection:
        root = connection.screen(screen).root
        pointer = root.query_pointer()
        result = dict(screen=next(i for i in range(connection.screen_count())
                                  if connection.screen(i).root.id == pointer.root.id),
                      point=[pointer.root_x, pointer.root_y], root=pointer.root.id,
                      child=pointer.child.id if pointer.child else 0,
                      same_screen=bool(pointer.same_screen), path=[root.id] if pointer.same_screen else [])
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
    print(json.dumps(observe(int(sys.argv[1]))))

# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
Журнал сохраняет последние 28 логических строк при частичном или объединённом чтении UTF-8 из канала; настоящий дочерний процесс продолжает писать с частотой 10 Гц. Настройка шрифта используется повторно в пределах одной записи сцены; при следующем обновлении ресурсы проверяются заново. Ограничение длины строки описано в поддерживаемом английском примере.

## Pango text layout

[Multilingual text sample](https://github.com/40oleg/nona/blob/main/site/samples/gui-text.linux.mjs): measured long labels, wrapped values and highlighted Unicode text. See the [text layout contract](../../reference/gui-elements#text-measurement-and-layout).

Составная кнопка с изображением и подписью остаётся одной остановкой Tab. Пассивный текст, поддерживаемые роли, имена и выбранное состояние доступны через AT-SPI. Обновления публикуются вместе со сценой; удалённые элементы исчезают из дерева. См. [пример и контракт доступности](/examples/gui#composite-buttons-and-accessible-scene-text).

Scroll containers support two-axis wheel/touchpad input, draggable scrollbars, focused keyboard scrolling and [viewport notifications](/reference/gui-elements#scroll-geometry-and-viewport-notifications). The shared reference includes a wide-table and append-to-end sample; hosted interaction receipts remain pending.

## Selection controls

The [dropdown/list API](/reference/gui-elements#dropdown-and-visible-list-selection)
uses stable IDs, preserves surviving selection/focus, and supports dependent
repository/branch choices. Build this Ubuntu 24.04 example with:

```sh
node dist/cli.js build site/samples/gui-selection.linux.mjs --target linux-x64 -o work/gui-selection
./work/gui-selection
```

<<< ../../../samples/gui-selection.linux.mjs{js}

## Multiline input and selectable output

The maintained English [multiline example and build command](/examples/gui#multiline-input-and-selectable-output)
cover editable JSON/questions, read-only selectable logs/SQL/diffs/cell values,
Ctrl+Enter submission, batched append/head trimming, explicit followEnd and
Unicode clipboard writing. The sample is `site/samples/gui-multiline.linux.mjs`;
it needs no external assets or Python child. See the shared [API contract](/reference/gui-elements#multiline-textview)
and [X11/Wayland acceptance protocol](/reference/gui#multiline-desktop-acceptance-692).
Hosted acceptance for the final revision remains pending.

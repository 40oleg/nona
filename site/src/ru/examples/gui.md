# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
Журнал сохраняет последние 28 логических строк при частичном или объединённом чтении UTF-8 из канала; настоящий дочерний процесс продолжает писать с частотой 10 Гц. Настройка шрифта используется повторно в пределах одной записи сцены; при следующем обновлении ресурсы проверяются заново. Ограничение длины строки описано в поддерживаемом английском примере.

Составная кнопка с изображением и подписью остаётся одной остановкой Tab. Пассивный текст, поддерживаемые роли, имена и выбранное состояние доступны через AT-SPI. Обновления публикуются вместе со сценой; удалённые элементы исчезают из дерева. См. [пример и контракт доступности](/examples/gui#composite-buttons-and-accessible-scene-text).

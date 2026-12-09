# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
Журнал сохраняет последние 28 логических строк при частичном или объединённом чтении UTF-8 из канала; настоящий дочерний процесс продолжает писать с частотой 10 Гц. Настройка шрифта используется повторно в пределах одной записи сцены; при следующем обновлении ресурсы проверяются заново. Ограничение длины строки описано в поддерживаемом английском примере.

## Выбор медиафайлов и моделей

`Window.chooseFile({filters})` асинхронно выбирает один локальный файл. Именованные фильтры задают шаблоны имени и MIME-типы; отмена возвращает `null`. `cancelFile()` отменяет только выбор файлов. Закрытие окна отменяет запрос; фокус возвращается только живому элементу. GTK использует портал рабочего стола или свой диалог; вид и поддержка фильтров зависят от системы.

[API: limits, lifecycle and platform capabilities](/reference/gui#asynchronous-filtered-file-selection). Ubuntu 24.04 x64 / GTK 4.14; X11 / Wayland.

```sh
node dist/cli.js build site/samples/gui-media.linux.mjs --target linux-x64 -o work/gui-media
node dist/cli.js build site/samples/gui-model.linux.mjs --target linux-x64 -o work/gui-model
```

<<< ../../../samples/gui-media.linux.mjs{js}

<<< ../../../samples/gui-model.linux.mjs{js}

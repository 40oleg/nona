# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
The log retains the latest 28 logical lines across partial/coalesced UTF-8 pipe reads; the real child still writes at 10Hz. Font setup is shared within each recording, with assets rechecked on the next update. See the maintained English example for the bounded producer-line contract.

## मीडिया और मॉडल फ़ाइल चयन

`Window.chooseFile({filters})` एक स्थानीय फ़ाइल को असिंक्रोनस रूप से चुनता है। नाम वाले फ़िल्टर फ़ाइलनाम पैटर्न और MIME प्रकार स्वीकार करते हैं; रद्द करने पर `null` मिलता है। `cancelFile()` केवल फ़ाइल चयन रद्द करता है। विंडो बंद होने पर चयन रद्द होता है; फ़ोकस केवल सक्रिय नियंत्रण पर लौटता है। GTK डेस्कटॉप पोर्टल या अपना चयनकर्ता उपयोग कर सकता है; रूप और फ़िल्टर समर्थन सिस्टम पर निर्भर हैं।

[API: limits, lifecycle and platform capabilities](/reference/gui#asynchronous-filtered-file-selection). Ubuntu 24.04 x64 / GTK 4.14; X11 / Wayland.

```sh
node dist/cli.js build site/samples/gui-media.linux.mjs --target linux-x64 -o work/gui-media
node dist/cli.js build site/samples/gui-model.linux.mjs --target linux-x64 -o work/gui-model
```

<<< ../../../samples/gui-media.linux.mjs{js}

<<< ../../../samples/gui-model.linux.mjs{js}

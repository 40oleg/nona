# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
The log retains the latest 28 logical lines across partial/coalesced UTF-8 pipe reads; the real child still writes at 10Hz. Font setup is shared within each recording, with assets rechecked on the next update. See the maintained English example for the bounded producer-line contract.

चित्र और लेबल वाला बटन Tab क्रम में एक ही स्थान रखता है। निष्क्रिय पाठ, समर्थित भूमिकाएँ, नाम और चयन स्थिति AT-SPI में दृश्य के साथ प्रकाशित होते हैं; अलग किए गए तत्व सुलभता वृक्ष से हट जाते हैं। [उदाहरण और सुलभता अनुबंध](/examples/gui#composite-buttons-and-accessible-scene-text) देखें।

# Native Ubuntu desktop

`nona:gui` provides experimental native GTK windows, retained layout/drawing, buttons, text entry, toggles, focus/shortcuts and asynchronous system folder selection on Ubuntu 24.04 x64 with GTK 4.14. See the shared English [API and installation contract](/reference/gui), [retained API](/reference/gui-elements) and [two-screen example](/examples/gui). Hosted X11/Wayland receipts at scales 1/2 and a live scale change remain pending; stock Ubuntu 20.04 dependencies are unsupported.

The shared English [example and exact ELF build command](/examples/gui) is the maintained source for this experimental API. Distribute the local `gui-assets/` directory beside the executable. The sample covers service/log and settings screens while a real child writes stdout. Native acceptance remains open until the hosted artifacts pass.
The log retains the latest 28 logical lines across partial/coalesced UTF-8 pipe reads; the real child still writes at 10Hz. Font setup is shared within each recording, with assets rechecked on the next update. See the maintained English example for the bounded producer-line contract.

## মিডিয়া ও মডেল ফাইল নির্বাচন

`Window.chooseFile({filters})` অসিঙ্ক্রোনাসভাবে একটি স্থানীয় ফাইল নির্বাচন করে। নামযুক্ত ফিল্টার ফাইলনামের প্যাটার্ন ও MIME ধরন গ্রহণ করে; বাতিল করলে `null` ফেরত আসে। `cancelFile()` শুধু ফাইল নির্বাচন বাতিল করে। উইন্ডো বন্ধ হলে নির্বাচন বাতিল হয়; ফোকাস শুধু সক্রিয় নিয়ন্ত্রণে ফিরে যায়। GTK ডেস্কটপ পোর্টাল বা নিজস্ব নির্বাচক ব্যবহার করতে পারে; প্রদর্শন ও ফিল্টার সমর্থন সিস্টেমের ওপর নির্ভর করে।

[API: limits, lifecycle and platform capabilities](/reference/gui#asynchronous-filtered-file-selection). Ubuntu 24.04 x64 / GTK 4.14; X11 / Wayland.

```sh
node dist/cli.js build site/samples/gui-media.linux.mjs --target linux-x64 -o work/gui-media
node dist/cli.js build site/samples/gui-model.linux.mjs --target linux-x64 -o work/gui-model
```

<<< ../../../samples/gui-media.linux.mjs{js}

<<< ../../../samples/gui-model.linux.mjs{js}

// Window.open() can return before the compositor maps and scales its surface.
export function observeReadySurface(window, onReady) {
    const configuredScale = Number(process.env.GDK_SCALE || "1");
    const check = setInterval(() => {
        if (!window.isOpen) {
            clearInterval(check);
            return;
        }
        const surface = window.inspectSurface();
        if (
            surface.mapped &&
            surface.width > 1 &&
            surface.height > 1 &&
            surface.scaleFactor === configuredScale
        ) {
            clearInterval(check);
            onReady(surface);
        }
    }, 50);
}

import { unlinkSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

// Only the exact image written by this worker is eligible for cleanup.
// Keep exhausted lock errors intact: they are operational replay failures.
export async function removeOwnedImage(
    imagePath,
    {
        platform = process.platform,
        unlink = unlinkSync,
        delay = setTimeout,
    } = {},
) {
    for (let retries = 0; ; retries++) {
        try {
            unlink(imagePath);
            return;
        } catch (error) {
            if (
                platform !== "win32" ||
                (error.code !== "EBUSY" && error.code !== "EPERM") ||
                retries >= 10
            )
                throw error;
        }
        await delay(100);
    }
}

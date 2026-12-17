import { runtimeBuffer } from "../lib/sources.generated.js";
/** Node Buffer backed by the runtime's native typed arrays. */
export const bufferPreludeSource = runtimeBuffer;

// Filesystem promise reads need the Buffer constructor and methods without
// the URL, Blob or stream implementations in the full buffer module.
export const bufferCorePreludeSource = bufferPreludeSource.replace(
    /\/\*@@BUFFER_EXTRAS\{\*\/[\s\S]*?\/\*\}@@BUFFER_EXTRAS\*\//g,
    "",
);

import { getTarget, type Target } from "../target.js";
import { fsConstants } from "./fs-constants.js";

/** The filesystem subset of node:constants, without linking node:fs. */
export function constantsModuleSource(target: Target): string {
    const { os, arch } = getTarget(target)!;
    const constants = fsConstants(os, arch);
    return (
        `const constants = ${JSON.stringify(constants)};\n` +
        "export default constants;\n" +
        `export const {${Object.keys(constants).join(",")}} = constants;\n`
    );
}

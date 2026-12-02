import { readFileSync } from "node:fs";
import { guiWrapper } from "./gui-native.js";

// Small hosted compiled shim only. Keep the actual sample's tree, decoder,
// framing, paint and activation; replace its OS child/timer edges. Each source
// is a fresh process, with no warmup update before the measured first burst.
export function coldDesktopSource(first: number, searchBaseline = false) {
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    const setup = sample.slice(0, sample.indexOf("// A real child"));
    let stdout = sample.slice(
        sample.indexOf("const logDecoder"),
        sample.indexOf("const timer"),
    );
    if (searchBaseline) {
        const start = stdout.indexOf("function appendLog("),
            end = stdout.indexOf("child.stdout.on(");
        stdout =
            stdout.slice(0, start) +
            readFileSync("tests/fixtures/gui/stdout-search.js", "utf8") +
            stdout.slice(end);
    }
    return `import {StringDecoder} from 'node:string_decoder';
import {Buffer} from 'node:buffer';
${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const callbacks={},child={stdout:{on(name,callback){callbacks[name]=callback;}},on(){},kill(){}};
${setup}
${stdout}
const stat=globalThis.guiControlStat;
let decodeN=0,decodeMs=0,frameN=0,frameMs=0,paintN=0,paintMs=0;
let frameAtN=0,frameAtMs=0;
const decode=logDecoder.write,paint=logText.update;
logDecoder.write=function(chunk){
 const n=stat(96),at=performance.now(),value=decode.call(this,chunk);
 decodeMs=performance.now()-at;decodeN=stat(96)-n;
 frameAtN=stat(96);frameAtMs=performance.now();return value;
};
logText.update=function(patch){
 frameMs=performance.now()-frameAtMs;frameN=stat(96)-frameAtN;
 const n=stat(96),at=performance.now();const value=paint.call(this,patch);
 paintMs=performance.now()-at;paintN=stat(96)-n;return value;
};
// Preparation is outside the measured callback; its first paint sees the fresh
// production scene, still containing Waiting for child stdout and Actions: 0.
let chunk='';for(let i=0;i<${first};i++)chunk+='service stdout '+i+'\\n';
const bytes=Buffer.from(chunk),n=stat(96),at=performance.now();
callbacks.data(bytes);
const callbackMs=performance.now()-at,callbackN=stat(96)-n;
const beforePacket=window._scenePacket,beforeScene=window._scene;
const beforeStatus=stat(96),statusAt=performance.now();activate();
const statusMs=performance.now()-statusAt,statusN=stat(96)-beforeStatus;
console.log('cold-cost decode',decodeN,decodeMs);
console.log('cold-cost framing',frameN,frameMs);
console.log('cold-cost paint',paintN,paintMs);
console.log('cold-cost stdout',callbackN,callbackMs);
console.log('cold-cost first-status',statusN,statusMs);
console.log('cold-result',lines,logs.length,logText.properties.text===chunk.slice(0,-1),status.properties.text==='Actions: 1 · gateway',window._scenePacket[12]===1,beforePacket!==window._scenePacket,beforeScene!==window._scene);
window.dispose();`;
}

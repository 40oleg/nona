import { readFileSync } from "node:fs";
import { guiWrapper, guiProbeFont, guiProbeImage } from "./gui-native.js";

// Physical X11 2x forced job 142679885332 at 6ceeca56. Replay only the
// observed application deliveries; surface/AT-SPI observations cause no JS.
export function firstSettingsReplay(wrapper = guiWrapper) {
    const events = JSON.parse(
        readFileSync("tests/fixtures/gui/first-settings-6ceeca56.json", "utf8"),
    );
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace('"gui-assets/Abel-Regular.ttf"', JSON.stringify(guiProbeFont))
        .replace('"gui-assets/pixels.png"', JSON.stringify(guiProbeImage));
    let source = `import {StringDecoder} from 'node:string_decoder';
import {Buffer} from 'node:buffer';
${wrapper}
globalThis.__nonaIoLoop=()=>{};
const callbacks={},child={stdout:{on(name,callback){callbacks[name]=callback;}},on(){},kill(){}};
${sample.slice(0, sample.indexOf("// A real child"))}
${sample.slice(sample.indexOf("const logDecoder"), sample.indexOf("const timer"))}
function receipt(name){
 const p=window._scenePacket,raw=new Uint8Array(p.buffer),view=new DataView(p.buffer),rows=[];
 for(let i=0;i<p[10];i++){
  const at=640+i*128,bytes=Buffer.from(raw.subarray(at,at+128)),strings=[];
  for(const j of [4,120,124]){const offset=view.getUint32(at+j,true);strings.push(offset?Buffer.from(raw.subarray(offset,raw.indexOf(0,offset)+1)).toString('hex'):'');bytes.writeUInt32LE(0,j);}
  rows.push([bytes.toString('hex'),strings]);
 }
 console.log('receipt',name,JSON.stringify(rows),JSON.stringify(window._scene.bounds.map(b=>[b.element.id,b.x,b.y,b.width,b.height,b.inheritedClip])),JSON.stringify([...window._attached].map(([id,a])=>[id,a.epoch,a.props.text,a.props.checked])),lines,ticks,jobs,input.properties.text,log.properties.scrollY);
}
receipt('initialization');
`;
    const codes: Record<string, number> = {
        activate: 4,
        input: 5,
        change: 6,
        focus: 7,
        blur: 8,
        keydown: 9,
        keyup: 10,
        pointerdown: 11,
        pointerup: 13,
    };
    const names: Record<string, string> = {
        "Service name": "input",
        "Run service": "run",
        "Scroll log": "scroll",
        Settings: "settings",
        Services: "services",
    };
    let next = 0,
        deliveries = 0;
    for (const event of events) {
        let code = "";
        if (event.type === "stdout") {
            const text =
                Array.from(
                    { length: event.lines - next },
                    (_, i) => "service stdout " + (next + i),
                ).join("\n") + "\n";
            next = event.lines;
            code = `callbacks.data(Buffer.from(${JSON.stringify(text)}));`;
        } else if (event.type === "timer")
            code = 'ticks++;trace("timer",{disposed});';
        else if (event.type === "promise")
            code = 'jobs++;trace("promise",{disposed});';
        else if (event.type === "resize")
            code = `deliverEvent({session:window._session,code:2,width:${event.width},height:${event.height}});`;
        else if (event.type === "scale")
            code = `deliverEvent({session:window._session,code:3,scaleFactor:${event.scaleFactor}});`;
        else if (event.type === "shortcut")
            code =
                "globalThis.firstSettings=true;deliverEvent({session:window._session,code:12,value:1});globalThis.firstSettings=false;";
        else if (event.type === "scroll-shortcut") code = "scrollLog();";
        else if (codes[event.type] && names[event.name]) {
            const element = names[event.name];
            code = `deliverEvent({session:window._session,code:${codes[event.type]},id:${element}.id,epoch:state(${element}).epoch,value:${event.keyval || 0},modifiers:${event.checked ? 1 : 0},revision:0,text:${JSON.stringify(event.text || "")},x:0,y:0});`;
        }
        if (code) {
            deliveries++;
            source +=
                code +
                `receipt(${JSON.stringify(event.seq + ":" + event.type)});\n`;
        }
    }
    source += `navigate('services');receipt('return');activate();receipt('status');callbacks.data(Buffer.from('service stdout 674\\nservice stdout 675\\n'));receipt('stdout');
console.log('result',lines,logs.length,ticks,jobs,actions,root.bounds.width,root.bounds.height,log.bounds.width,input.properties.text,log.properties.scrollY,window._scenePacket[10],window._scene.bounds.length);
window.dispose();`;
    return {
        source,
        observations: events.length,
        callbacks: events.filter((e: any) => e.type === "stdout").length,
        receipts: deliveries + 4,
    };
}

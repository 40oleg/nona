import { readFileSync } from "node:fs";
import { guiWrapper, guiProbeFont, guiProbeImage } from "./gui-native.js";

// Artifact 15452244882 (PID 4722, f21a6312): actual stdout boundaries and live
// state before Ctrl+S. Only the OS child/timer edges are replaced. Includes
// cold open, the first resize, real navigate/setChildren, and the return path.
export function fullDesktopSource(wrapper = guiWrapper) {
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace('"gui-assets/Abel-Regular.ttf"', JSON.stringify(guiProbeFont))
        .replace('"gui-assets/pixels.png"', JSON.stringify(guiProbeImage));
    const setup = sample.slice(0, sample.indexOf("// A real child")),
        stdout = sample.slice(
            sample.indexOf("const logDecoder"),
            sample.indexOf("const timer"),
        );
    return `import {StringDecoder} from 'node:string_decoder';
import {Buffer} from 'node:buffer';
${wrapper}
globalThis.__nonaIoLoop=()=>{};
const callbacks={},child={stdout:{on(name,callback){callbacks[name]=callback;}},on(){},kill(){}};
const stat=globalThis.guiControlStat;
const cold=stat(96);
${setup}
console.log('full-cost','open',stat(96)-cold);
${stdout}
function decoded(p){
 const raw=new Uint8Array(p.buffer),v=new DataView(p.buffer),records=[];
 const string=at=>{const n=v.getUint32(at,true);return n?new TextDecoder().decode(raw.subarray(n,raw.indexOf(0,n))):'';};
 for(let i=0;i<p[10];i++){const at=640+i*128,row=[v.getUint32(at,true)];for(let j=0;j<14;j++)row.push(v.getFloat64(at+8+j*8,true));row.push(string(at+4),string(at+120),string(at+124));records.push(row);}
 return JSON.stringify(records);
}
function frames(element){return [element.bounds,...element.children.flatMap(frames)];}
function clearRules(element){state(element).layout=null;for(const child of element.children)clearRules(child);}
function check(name,action){
 const old=window._scenePacket,saved=Buffer.from(old.buffer).toString('hex'),scene=window._scene,metadata=JSON.stringify([...scene.textRecords]);
 const n=stat(96);action();const cost=stat(96)-n;
 const result=decoded(window._scenePacket),bounds=JSON.stringify(frames(root)),attachments=JSON.stringify([...window._attached]);
 const candidate=window._scenePacket,current=window._scene,attached=window._attached,spare=window._spareScene,props=window._sceneProps;
 clearRules(root);window._render(false,true);
 if(result!==decoded(window._scenePacket)||bounds!==JSON.stringify(frames(root))||attachments!==JSON.stringify([...window._attached])||saved!==Buffer.from(old.buffer).toString('hex')||metadata!==JSON.stringify([...scene.textRecords]))throw Error('full scene parity');
 window._scenePacket=candidate;window._scene=current;window._attached=attached;window._spareScene=spare;window._sceneProps=props;
 console.log('full-cost',name,cost);
 console.log('full-receipt',name,result,bounds);
}
check('initial',()=>{});
let next=0;
function data(end){let chunk='';while(next<end)chunk+='service stdout '+next+++'\\n';callbacks.data(Buffer.from(chunk));}
for(const end of [24,71,119,135,164,187,213,232,260,289,311,339,356,375,397,413,433,455,485,506,527,544,560,604,625,683]) {
 data(end);if([24,135,164].includes(end))activate();
 if([289,375,455,506].includes(end))acceptControlState(input,{code:5,text:[289,455].includes(end)?'gateway🐈':'gateway🐈x'});
 if(end===560)scrollLog();
 if(end===625)check('resize',()=>{window._scaleFactor=2;window._width=820;window._height=700;window._render(true);});
}
check('settings',()=>navigate('settings'));
check('services',()=>navigate('services'));
check('equal-children',()=>servicePage.setChildren(servicePage.children));
if(log.properties.scrollY!==104)throw Error('scroll offset lost while switching pages: '+log.properties.scrollY);
check('invalidation',()=>logText.update({height:'auto',text:'one\\ntwo\\n三',padding:[0.1,0.2,0.3,0.4],color:'#12345678'}));
if(log.properties.scrollY!==0)throw Error('shortened content did not clamp the scroll offset: '+log.properties.scrollY);
check('changed-settings',()=>navigate('settings'));
check('changed-services',()=>navigate('services'));
check('status',activate);
check('stdout',()=>data(685));
console.log('full-result',lines,logs.length,input.properties.text,log.properties.scrollY,root.bounds.width,log.bounds.width);
window.dispose();`;
}

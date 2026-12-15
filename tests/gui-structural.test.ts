import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    canRunGuiProbe,
    guiWrapper,
    guiProbeFont,
    guiProbeImage,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiControlProbe } from "./helpers/gui-controls-native.js";

function transitions(wrapper = guiWrapper) {
    return `import {Buffer} from 'node:buffer';
${wrapper}
globalThis.__nonaIoLoop=()=>{};
const image=${JSON.stringify(guiProbeImage)},font=${JSON.stringify(guiProbeFont)};
function leaf(text){return new Element('text',{text,height:57.3,font,fontFamily:'Abel',padding:[0.1,0.2,0.3,0.4]});}
const text=leaf('a\\n🐈\\n'),entry=new Element('entry',{text:'live',accessibleName:'Edit'}),toggle=new Element('toggle',{text:'Enabled'});
const drawingInput=[{op:'fillRect',x:1.2,y:2.3,width:33.3,height:11.1,color:'#abcdef12'}];
const shape=new Element('drawing',{height:44,commands:drawingInput});
const branch=new Element('column',{height:230,gap:0.1,clip:true},[text,entry,toggle,shape]);
const unvisited=new Element('column',{height:210},[leaf('never rendered\\n'),new Element('button',{text:'New'})]);
const fixed=new Element('row',{height:66},[new Element('image',{src:image,width:33,height:33}),leaf('stable')]);
const page=new Element('stack',{height:260},[branch]);
const scrolled=leaf('x\\ny\\nz'),scroll=new Element('column',{height:60,scroll:true},[scrolled]);
const root=new Element('column',{padding:0.3,gap:0.2,align:'stretch'},[fixed,page,scroll]);
const window=new Window({width:601,height:701}).setRoot(root).open();
drawingInput[0].color='#000000';
let checks=0;
function hex(p){return Buffer.from(p.buffer).toString('hex');}
function decoded(p){
 const raw=new Uint8Array(p.buffer),view=new DataView(p.buffer),rows=[];
 const string=at=>{const n=view.getUint32(at,true);if(n && (n<640+p[10]*128 || n>=p[11] || raw.indexOf(0,n)<0))throw Error('pointer bounds');return n?new TextDecoder().decode(raw.subarray(n,raw.indexOf(0,n))):'';};
 for(let i=0;i<p[10];i++){const at=640+i*128,row=[p[160+i*32]];for(let j=0;j<14;j++)row.push(view.getFloat64(at+8+j*8,true));row.push(string(at+4),string(at+120),string(at+124));rows.push(row);}
 return JSON.stringify(rows);
}
function frames(e){return [e.bounds,...e.children.flatMap(frames)];}
function staging(scene){return JSON.stringify(scene.bounds.map(b=>[b.x,b.y,b.width,b.height,b.epoch,b.previousProps]));}
function check(action){
 const old=window._scenePacket,before=hex(old),metadata=JSON.stringify([...window._scene.textRecords]);
 const prior=window._scene,priorFrames=staging(prior);
 action();
 const packet=window._scenePacket,scene=window._scene,spare=window._spareScene,props=window._sceneProps,attached=window._attached;
 const actual=decoded(packet),bounds=JSON.stringify(frames(root)),controls=JSON.stringify([...attached]);
 window._render(false,true);
 if(actual!==decoded(window._scenePacket)||bounds!==JSON.stringify(frames(root))||controls!==JSON.stringify([...window._attached])||before!==hex(old)||metadata!==JSON.stringify([...prior.textRecords])||priorFrames!==staging(prior))throw Error('structural oracle '+checks);
 window._scenePacket=packet;window._scene=scene;window._spareScene=spare;window._sceneProps=props;window._attached=attached;
 checks++;
}
check(()=>{});
check(()=>{window._width=623.25;window._height=702.3;window._render(true);});
check(()=>text.update({text:'short\\n\\n尾\\n'}));
check(()=>scroll.update({scrollY:13.3,scrollX:0.1}));
check(()=>scrolled.update({color:'#abcdef',text:'changed\\npaint'}));
check(()=>scroll.update({scrollY:15.5}));
check(()=>scroll.setChildren([leaf('replacement\\nclip')]));
const focusedEpoch=state(entry).epoch;
entry.focus();
check(()=>page.setChildren([unvisited]));
check(()=>page.setChildren([branch]));
if(state(entry).epoch<=focusedEpoch)throw Error('reattachment epoch');
check(()=>text.update({text:'long'.repeat(50)+'\\nend'}));
check(()=>page.setChildren([unvisited]));
check(()=>{
 const packet=window._scenePacket,scene=window._scene,spare=window._spareScene;
 text.update({text:'hidden edit\\n🐈'});
 if(window._scenePacket!==packet||window._scene!==scene||window._spareScene!==spare)throw Error('detached text repainted the live scene');
});
check(()=>page.setChildren([branch]));
check(()=>page.setChildren([unvisited]));
check(()=>shape.update({commands:[{op:'circle',x:4,y:5,radius:3,color:'#f00fff'}]}));
check(()=>page.setChildren([branch]));
check(()=>{acceptControlState(entry,{code:5,text:'native 🐈'});acceptControlState(toggle,{code:6,value:1});page.setChildren([branch]);});
check(()=>root.setChildren([scroll,page,fixed]));
check(()=>root.update({clip:true,padding:[1.1,2.2,3.3,4.4],align:'center'}));
check(()=>branch.update({x:0.1,y:0.2,width:280.2,clip:false}));
check(()=>{branch.setChildren([shape,toggle,entry,text]);});
check(()=>{branch.setChildren([shape,toggle,entry]);unvisited.setChildren([text]);});
check(()=>page.setChildren([unvisited]));
check(()=>text.update({height:'auto',text:'auto\\n\\n\\n',fontFamily:'Sans'}));
check(()=>{window._width=433.3;window._height=611;window._render(true);});
check(()=>page.setChildren([branch]));
check(()=>unvisited.dispose());
const otherLabel=leaf('independent'),otherRoot=new Element('column',{},[otherLabel]);
const other=new Window().setRoot(otherRoot).open(),otherPacket=hex(other._scenePacket);
check(()=>fixed.setChildren([leaf('replacement')]));
if(hex(other._scenePacket)!==otherPacket)throw Error('independent window');
check(()=>{process.execPath='/changed/bin/demo';fixed.setChildren([new Element('image',{src:'pixels.png',width:33,height:33})]);});
check(()=>{process.execPath='/changed-again/bin/demo';page.setChildren([branch]);});
window.close();window.open();check(()=>{});
other.dispose();window.dispose();
if(window._spareScene || window._scenePacket || window._sceneProps)throw Error('disposed retention');
console.log('structural',checks);
`;
}

test("GUI structural spans match fresh construction through cold navigation and late invalidation", () => {
    const output: string[] = [];
    runInNewContext(transitions().replace(/^import .*;\r?\n/gm, ""), {
        Buffer,
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        process: { execPath: "/app/bin/demo" },
        console: { log: (...args: unknown[]) => output.push(args.join(" ")) },
        guiNative(p: Uint32Array) {
            if (p[0] === 1) {
                p[1] = 0;
                p[2] = 1;
            }
            return 0;
        },
    });
    assert.deepEqual(output, ["structural 31"]);
});

test(
    "GUI structural spans and compact records preserve first transitions in ordinary compiled code",
    { skip: !canRunGuiProbe },
    () => {
        const result = runGuiProbe(
            guiControlProbe(transitions(), false, { fixedClock: true }),
        );
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(result.stdout, "structural 31\n");
    },
);

test(
    "GUI compact numeric records validate offset views and reject unsupported arrays without writes",
    { skip: !canRunGuiProbe },
    () => {
        const result = runGuiProbe(
            guiControlProbe(
                `import {Buffer} from 'node:buffer';
const write=globalThis.guiWriteRecord,buffer=new ArrayBuffer(512),raw=new Uint8Array(buffer);raw.fill(193);
const packet=new Uint32Array(buffer,64,64),args=[1,-0,3.25,4,5,6,7,8,9,10,11,12,13,14];
const hex=()=>Buffer.from(buffer).toString('hex');
const ok=write(packet,1,5,args),values=new Float64Array(buffer,200,14);
let same=ok && packet[32]===5 && raw[63]===193 && raw[320]===193;
for(let i=0;i<14;i++)same=same&&Object.is(values[i],args[i]);
let unsupported=0;const sparse=[1,2];delete sparse[1];
const getter=[1,2];Object.defineProperty(getter,'1',{get(){throw Error('getter');}});
for(const value of [sparse,getter,[1,'2'],[1,undefined],{},new Float64Array(2),new Proxy([1],{})]){const before=hex();if(!write(packet,0,1,value)&&before===hex())unsupported++;}
let rejected=0;
for(const value of [[packet,2,1,[]],[packet,-1,1,[]],[packet,0,18,[]],[new Uint8Array(256),0,1,[]],[packet,0.5,1,[]],[new Uint32Array(new ArrayBuffer(256,{maxByteLength:512})),0,1,[]]]){
 const before=hex();
 try{write(...value);}catch(e){if(before===hex())rejected++;}
}
console.log('records',same,unsupported,rejected);`,
                false,
            ),
        );
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(result.stdout, "records true 7 6\n");
    },
);

for (const replace of [false, true])
    test(
        `GUI failed structural ${replace ? "replacement" : "span copy"} preserves the committed transaction in ordinary compiled code`,
        { skip: !canRunGuiProbe },
        () => {
            const source = `import {Buffer} from 'node:buffer';
${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const label=new Element('text',{text:'a\\n🐈',height:60}),input=new Element('entry',{text:'live'});
const branch=new Element('column',{},[label,input]),root=new Element('stack',{},[branch]);
const window=new Window().setRoot(root).open(),packet=window._scenePacket,priorScene=window._scene,props=window._sceneProps,spare=window._spareScene,attached=window._attached;
const bytes=Buffer.from(packet.buffer).toString('hex'),metadata=JSON.stringify([...priorScene.textRecords]),bounds=JSON.stringify(root.bounds),epoch=state(input).epoch;
const next=${replace ? "new Element('text',{text:'first visit'})" : "branch"};
let failed=false;try{root.setChildren([next]);}catch(e){failed=true;}
console.log('rollback',failed,window._scenePacket===packet,window._scene===priorScene,window._spareScene===spare,window._sceneProps===props,window._attached===attached,root.children[0]===branch,Buffer.from(packet.buffer).toString('hex')===bytes,JSON.stringify([...priorScene.textRecords])===metadata,JSON.stringify(root.bounds)===bounds,state(input).epoch===epoch);
root.setChildren([next]);console.log('retry',window._scenePacket!==packet,root.children[0]===next);window.dispose();`;
            const result = runGuiProbe(
                guiControlProbe(source, false, {
                    fixedClock: true,
                    failSecondRecording: true,
                }),
            );
            assert.equal(result.error, undefined);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            assert.equal(
                result.stdout,
                "rollback true true true true true true true true true true true\nretry true true\n",
            );
        },
    );

test("GUI structural reuse discards reservations when a fresh scene fits the actual byte cap", () => {
    const context: any = {
        Buffer,
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        process: { execPath: "/app/bin/demo" },
        guiNative(p: Uint32Array) {
            if (p[0] === 1) {
                p[1] = 0;
                p[2] = 1;
            }
            return 0;
        },
    };
    runInNewContext(
        guiWrapper +
            `
globalThis.__nonaIoLoop=()=>{};
// Keep the recording-capacity filler offscreen: visible accessibility text
// also occupies the bounded submission, independently of draw reservations.
const label=new Element('text',{text:'first',height:1}),fill=new Element('text',{text:'x',x:-10,width:1,height:1});
const root=new Element('stack',{},[...Array.from({length:42},()=>new Element('text',{text:'ࠀ'.repeat(65535),x:-10,width:1,height:1})),label,fill]);
const window=new Window().setRoot(root).open();
const n=Math.floor((8388608-window._scene.bytes-8200)/3);
fill.update({text:'ࠀ'.repeat(n)});window._render(false,true);
label.update({text:'a'.repeat(2000)});
const previous=window._scenePacket,saved=Buffer.from(previous.buffer).toString('hex');
root.setChildren([...root.children,new Element('drawing',{height:1,commands:Array.from({length:28},()=>({op:'circle',x:0,y:0,radius:1,color:'#ffffff'}))})]);
const compact=window._scenePacket;
window._render(false,true);
globalThis.result=[compact.byteLength<=8388608,Buffer.from(compact.buffer).equals(Buffer.from(window._scenePacket.buffer)),Buffer.from(previous.buffer).toString('hex')===saved];
window.dispose();`,
        context,
    );
    assert.deepEqual(Array.from(context.result), [true, true, true]);
});

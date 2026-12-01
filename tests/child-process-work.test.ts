import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { RuntimeBuilder } from "../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../src/runtime/function-builtin.js";
import {
    countGuiAllocations,
    guiAllocationCounter,
} from "./helpers/gui-allocation-counter.js";
import {
    canRunGuiProbe,
    probeProgram,
    runGuiProbe,
} from "./helpers/gui-native.js";

// Actual shared pipe implementation, with only the nonblocking OS boundary
// replaced. Both stdout and stderr reuse its single native read scratch buffer.
const common = readFileSync("src/lib/modules/child-process-common.js", "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace(/^export default /gm, "void ")
    .replace(/^export /gm, "");

const mixedPipeWork = `import {EventEmitter} from 'node:events';
import {Buffer} from 'node:buffer';
import {Readable,Writable} from 'node:stream';
const input=[Buffer.from('positive pipe data 0123456789 ü-🐈\\n'),Buffer.from('stderr chunk with bytes 0123456789\\n')];
let turn=0,closed=0,reads=0,writes=0,callbacks=0,promises=0,ticks=0,bytes=0;
const retained=[];
const sys={READ:1,WRITE:2,EXIT:4,
 read(handle,buffer){reads++;if(turn===13)return 0;input[handle-42].copy(buffer);return input[handle-42].length;},
 write(handle,buffer,offset,length){writes++;return length;},close(){closed++;},
 poll(targets){return targets.map((_,i)=>i);}};
globalThis.__nonaIoLoop=()=>{};
${common}
const out=pipeReadable(42),err=pipeReadable(43),sink=pipeWritable(44);
out.on('data',chunk=>{retained.push(chunk);bytes+=chunk.length;sink.write(chunk,()=>{callbacks++;process.nextTick(()=>{ticks++;});Promise.resolve().then(()=>{promises++;});});});
err.on('readable',()=>{let chunk;while((chunk=err.read())!==null){bytes+=chunk.length;retained.push(chunk);}});
sink.on('error',e=>{throw e;});
let before=0,epoch=0;
function step(){turn++;const n=poller.poll(0);for(let i=0;i<n;i++)poller.run(i);if(turn<13)setTimeout(step,0);else sink.end(()=>setTimeout(done,0));}
function done(){const cost=globalThis.pipeWorkAllocations()-before;console.log('cost',cost);console.log('collections',globalThis.pipeWorkEpoch()-epoch);console.log('effect',turn,reads,writes,callbacks,promises,ticks,bytes,closed,retained.length,retained[0].toString()===input[0].toString(),retained[1].toString()===input[1].toString());}
process.nextTick(()=>{before=globalThis.pipeWorkAllocations();epoch=globalThis.pipeWorkEpoch();setTimeout(step,0);});`;

function runCounted(source: string) {
    const program = probeProgram(source, false),
        b = new RuntimeBuilder();
    countGuiAllocations(program);
    b.bundle = program;
    for (const [name, symbol] of [
        ["Allocations", guiAllocationCounter],
        ["Epoch", "rt.gcEpoch"],
    ]) {
        const id = "pipe.work." + name;
        prependFunctionBuiltin(b, id, "pipeWork" + name, 0, "rt.globalObject");
        b.fn(id + ".code", 8, (a) => {
            a.load("rax", { rip: symbol! });
            a.cvtsi2sd("xmm0", "rax");
            a.mov("rax", 3);
            a.store({ base: "rcx" }, "rax");
            a.storesd({ base: "rcx", disp: 8 }, "xmm0");
        });
    }
    const result = runGuiProbe(program);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(
        result.stdout,
        /^collections 0$/m,
        "ordinary intervals must not hide collections",
    );
    return result.stdout;
}

test(
    "recurring mixed child pipes bound whole-path allocations while draining both outputs",
    { skip: !canRunGuiProbe },
    (t) => {
        const stdout = runCounted(mixedPipeWork);
        assert.match(stdout, /effect 13 26 12 12 12 12 876 3 24 true true\n$/);
        const cost = Number(stdout.match(/^cost (\d+)\n/)?.[1]);
        t.diagnostic(`completed mixed-path allocations: ${cost}`);
        assert.ok(cost < 2800, `redundant internal stream work: ${cost}`);
    },
);

const argv = [
    "sh",
    "",
    "ü",
    "🐈",
    "e\u0301",
    "\ud800",
    "--name=桌面",
    "equal",
    "equal!".slice(0, 5),
];
const envp = Array.from(
    { length: 135 },
    (_, i) =>
        "DESKTOP_TEST_" +
        i +
        "=" +
        ["plain-012345678901234567890123456789", "ü-🐈-桌面", "", "e\u0301"][
            i % 4
        ],
);
envp.push("PATH=:/usr/local/bin:/usr/bin:/bin:", "EMPTY=");
const strings = ["/usr/bin/sh", "", "/tmp/ü-🐈"];

function packingBytes(argv: string[], envp: string[], strings: string[]) {
    const address = 4296015872,
        slots = argv.length + envp.length + 2;
    const values = [...argv, ...envp, ...strings].map((s) =>
        Buffer.from(s + "\0"),
    );
    const bytes = Buffer.alloc(
        slots * 8 + values.reduce((n, b) => n + b.length, 0),
    );
    let offset = slots * 8,
        index = 0,
        slot = 0;
    const pointers = [];
    for (const list of [argv, envp, strings]) {
        for (const _ of list) {
            const data = values[index++]!;
            if (list === strings) pointers.push(address + offset);
            else bytes.writeBigUInt64LE(BigInt(address + offset), 8 * slot++);
            bytes.set(data, offset);
            offset += data.length;
        }
        if (list !== strings) slot++;
    }
    return { address, bytes, pointers };
}

function expectedPacking() {
    const { address, bytes, pointers } = packingBytes(argv, envp, strings);
    return `effect ${address} ${Math.ceil(bytes.length / 4096) * 4096} ${address} ${address + 8 * (argv.length + 1)} ${JSON.stringify(pointers)} ${bytes.toString("hex")}\n`;
}

test(
    "Linux argument packing bounds whole-path allocations and preserves every native byte",
    { skip: !canRunGuiProbe },
    (t) => {
        const linux = readFileSync(
            "src/lib/modules/child-process-linux.js",
            "utf8",
        ).replace(/^import .*;\r?\n/gm, "");
        const source = `import {Buffer} from 'node:buffer';
let copied=null;
function define(lib,n){return (...args)=>{if(n==='9')return 4296015872;if(n==='11')return 0;if(n==='293'){args[0][0]=10;args[0][1]=11;return 0;}if(n==='1'){copied=Buffer.from(args[1]);return args[2];}if(n==='0')return args[2];throw Error(n);};}
${linux}
const argv=${JSON.stringify(argv)},envp=${JSON.stringify(envp)},strings=${JSON.stringify(strings)};
const before=globalThis.pipeWorkAllocations(),epoch=globalThis.pipeWorkEpoch();
const result=argumentMemory(argv,envp,strings);
const cost=globalThis.pipeWorkAllocations()-before;
console.log('cost',cost);
console.log('collections',globalThis.pipeWorkEpoch()-epoch);
console.log('effect',result.address,result.size,result.argv,result.envp,JSON.stringify(result.pointers),copied.toString('hex'));`;
        const stdout = runCounted(source);
        assert.equal(
            stdout.slice(stdout.indexOf("effect ")),
            expectedPacking(),
        );
        const cost = Number(stdout.match(/^cost (\d+)\n/)?.[1]);
        t.diagnostic(`completed Linux packing allocations: ${cost}`);
        assert.ok(cost < 400, `redundant encoding and copies: ${cost}`);
    },
);

test("Linux packing retains empty vectors, distinct empty items and copy failure cleanup", () => {
    const linux = readFileSync(
        "src/lib/modules/child-process-linux.js",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    for (const lists of [
        [[], [], []],
        [
            ["", "same", "same"],
            ["", "EMPTY=", "=ü", "KEY=before\0after"],
            ["", "🐈"],
        ],
        [["\ud800"], ["\udc00"], []],
    ]) {
        for (const failure of [0, -12, -5]) {
            let unmapped = 0,
                maps = 0;
            const copies: Buffer[] = [];
            const context: any = {
                Buffer,
                TextEncoder,
                define(_lib: string, n: string) {
                    return (...args: any[]) => {
                        if (n === "9") {
                            maps++;
                            return failure === -12 ? failure : 0x100000;
                        }
                        if (n === "11") {
                            unmapped++;
                            return 0;
                        }
                        if (n === "293") {
                            args[0][0] = 10;
                            args[0][1] = 11;
                            return 0;
                        }
                        if (n === "1") {
                            if (failure) return failure;
                            copies.push(Buffer.from(args[1]));
                            return args[2];
                        }
                        if (n === "0") return args[2];
                        throw Error(n);
                    };
                },
            };
            runInNewContext(
                linux +
                    `\nglobalThis.result=argumentMemory(...${JSON.stringify(lists)});`,
                context,
            );
            assert.equal(maps, 1);
            assert.equal(unmapped, failure === -5 ? 1 : 0);
            if (failure) {
                assert.equal(context.result, failure);
                continue;
            }
            const bytes = Buffer.concat(copies),
                [a, e, s] = lists as string[][];
            let offset = 8 * (a!.length + e!.length + 2),
                slot = 0;
            for (const list of [a!, e!, s!]) {
                for (let i = 0; i < list.length; i++) {
                    if (list === s)
                        assert.equal(
                            context.result.pointers[i],
                            0x100000 + offset,
                        );
                    else
                        assert.equal(
                            Number(bytes.readBigUInt64LE(8 * slot++)),
                            0x100000 + offset,
                        );
                    const value = Buffer.from(list[i]! + "\0");
                    assert.deepEqual(
                        bytes.subarray(offset, offset + value.length),
                        value,
                    );
                    offset += value.length;
                }
                if (list !== s)
                    assert.equal(bytes.readBigUInt64LE(8 * slot++), 0n);
            }
            assert.equal(bytes.length, offset);
        }
    }
});

// Exercise the public low-level entry, not normalizeSpawnArguments: it forwards
// values unchanged to Linux. Only syscalls are mocked; packing and ownership
// through ChildProcess.spawn and sys.spawn are the production implementations.
function directSpawnSource() {
    const linux = readFileSync(
        "src/lib/modules/child-process-linux.js",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    return `import {EventEmitter} from 'node:events';
import {Buffer} from 'node:buffer';
import {Readable,Writable} from 'node:stream';
let maps=0,unmaps=0,calls=0,nextFd=10,copied=null,failure='',coercions=[];
const descriptors=[];
function define(lib,n){return (...args)=>{
 calls++;
 if(n==='9'){maps++;return failure==='mmap'?-12:4296015872;}
 if(n==='11'){unmaps++;return 0;}
 if(n==='293'){args[0][0]=nextFd++;args[0][1]=nextFd++;descriptors.push(args[0][0],args[0][1]);return 0;}
 if(n==='3'){const i=descriptors.indexOf(args[0]);if(i<0)throw Error('double close');descriptors.splice(i,1);return 0;}
 if(n==='1'){if(failure==='copy')return -5;copied=Buffer.from(args[1]);return args[2];}
 if(n==='0'){if(typeof args[1]==='number')return args[2];args[1][0]=-2;return failure==='exec'?4:0;}
 if(n==='57')return failure==='fork'?-11:123;
 if(n==='61'){args[1][0]=0;return 123;}
 if(n==='434')return -38;
 if(n==='14')return 0;
 throw Error('unexpected syscall '+n);
};}
globalThis.__nonaIoLoop=()=>{};
${linux}
${common}
function value(name,text,fail){let count=0;return {valueOf(){coercions.push(name);if(fail)throw Error('coercion '+name);count++;return count===1?text:'coerced twice';},toString(){throw Error('wrong coercion hint');}};}
function run(name,args,envPairs,cwd,mode){
 failure=mode||'';copied=null;coercions=[];
 const before=[maps,unmaps,calls],child=new ChildProcess();
 child.on('error',()=>{});
 let error='';
 try{child.spawn({file:'/bin/echo',args,envPairs,cwd,stdio:['inherit','inherit','inherit']});if(child._handle!==null)child._onExit(0,0);}
 catch(e){error=e.code||e.message;}
 console.log(JSON.stringify({name,error,maps:maps-before[0],unmaps:unmaps-before[1],calls:calls-before[2],coercions,descriptors,bytes:copied===null?null:copied.toString('hex')}));
}
run('number',['echo',123,''],[],undefined);
run('buffer',['echo',Buffer.from([255]),'tail'],['EMPTY='],undefined);
run('forms',['echo',null,undefined,false,-0,value('arg','ü-🐈')],[value('env','EMPTY=')],value('cwd','/tmp/桌面'));
for(const name of ['cwd','arg','env'])run('throw-'+name,['echo',value('arg','ü',name==='arg')],[value('env','KEY=value',name==='env')],value('cwd','/tmp',name==='cwd'));
for(const mode of ['mmap','copy','fork','exec'])run(mode,['echo',123,''],[],undefined,mode);
`;
}

function checkDirectSpawn(stdout: string) {
    const rows = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    assert.equal(rows.length, 10, stdout);
    const cases: [string[], string[], string[]][] = [
        [["echo", "123", ""], [], ["/bin/echo"]],
        [["echo", "\ufffd", "tail"], ["EMPTY="], ["/bin/echo"]],
        [
            ["echo", "null", "undefined", "false", "0", "ü-🐈"],
            ["EMPTY="],
            ["/bin/echo", "/tmp/桌面"],
        ],
    ];
    for (let i = 0; i < cases.length; i++) {
        const row = rows[i];
        assert.equal(row.error, "", row.name);
        assert.equal(row.maps, 1, row.name);
        assert.equal(row.unmaps, 1, row.name);
        assert.equal(
            row.bytes,
            packingBytes(...cases[i]!).bytes.toString("hex"),
        );
        assert.deepEqual(row.coercions, i === 2 ? ["cwd", "arg", "env"] : []);
    }
    // In the Buffer regression argv[2] must point after the replacement UTF-8
    // sequence, at 57, not into it at 55. Every pointer/byte is checked above.
    assert.equal(
        Number(Buffer.from(rows[1].bytes, "hex").readBigUInt64LE(16)),
        4296015872 + 57,
    );
    for (let i = 0; i < 3; i++) {
        const row = rows[3 + i];
        assert.equal(row.error, "coercion " + ["cwd", "arg", "env"][i]);
        assert.deepEqual(row.coercions, ["cwd", "arg", "env"].slice(0, i + 1));
        assert.equal(
            row.calls,
            0,
            "no native resources before coercion completes",
        );
        assert.equal(row.maps, 0);
        assert.equal(row.unmaps, 0);
        assert.equal(row.bytes, null);
    }
    for (const row of rows.slice(6)) {
        assert.equal(row.maps, 1, row.name);
        assert.equal(row.unmaps, row.name === "mmap" ? 0 : 1, row.name);
        assert.equal(
            row.bytes === null,
            row.name === "mmap" || row.name === "copy",
        );
        assert.equal(
            row.error,
            (
                { mmap: "ENOMEM", copy: "EIO", fork: "", exec: "" } as Record<
                    string,
                    string
                >
            )[row.name],
        );
    }
    for (const row of rows)
        assert.deepEqual(
            row.descriptors,
            [10, 11],
            "only the reusable copy pipe remains",
        );
}

test("ChildProcess.spawn preserves Linux coercion, pointers and cleanup", () => {
    const lines: string[] = [];
    runInNewContext(directSpawnSource().replace(/^import .*;\r?\n/gm, ""), {
        Buffer,
        TextEncoder,
        EventEmitter,
        Readable,
        Writable,
        process,
        console: { log: (line: string) => lines.push(line) },
    });
    checkDirectSpawn(lines.join("\n"));
});

test(
    "compiled ChildProcess.spawn preserves Linux coercion, pointers and cleanup",
    { skip: !canRunGuiProbe },
    () => {
        const result = runGuiProbe(probeProgram(directSpawnSource(), false));
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        checkDirectSpawn(result.stdout);
    },
);

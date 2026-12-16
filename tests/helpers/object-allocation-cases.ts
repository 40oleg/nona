// A small record-returning helper fits the production guarded inliner. The
// handwritten scalar control is a measurement witness, not a compiler change.
export const record = `
function pair(x) { return { x, y: x + 1 }; }
function work(n) { let sum = 0; for (let i = 0; i < n; i++) { const p = pair(i); sum += p.x + p.y; } return sum; }
console.log(work(20));`;
export const scalar = `
function work(n) { let sum = 0; for (let i = 0; i < n; i++) { const x = i, y = i + 1; sum += x + y; } return sum; }
console.log(work(20));`;
export const alias = `
function pair(x) { return { x, y: x + 1 }; }
function work(n) { let sum = 0; for (let i = 0; i < n; i++) { const p = pair(i); const q = p; q.x = 100; sum += p.x + p.y; } return sum; }
console.log(work(20));`;
export const exceptional = `
function pair(x) { return { x, y: x + 1 }; }
function work(n) { let sum = 0, previous; for (let i = 0; i < n; i++) { try { const p = pair(i); previous = p; if (i % 2) throw 0; sum += p.x + p.y; } catch (e) { sum += previous.x + previous.y; } } return sum; }
console.log(work(20));`;

// Small #720 characterization inputs; benchmark algorithms stay untouched.
export const nestedMatrix = `function f(a,b,n){
    let total=0;
    for(let row=0;row<n;row++) for(let column=0;column<n;column++){
        let sum=0;
        for(let k=0;k<n;k++) sum+=a[row][k]*b[k][column];
        total+=sum;
    }
    return total;
}`;

// The call writes the very cell read by the header and by the update.
export const capturedCounter = `function f(){
    let i=0,s=0;
    const change=()=>{i=3};
    for(;i<5;i++){s+=i;if(i===1)change()}
    return s;
}`;

export const flatTypedLoop = `function f(a,n){
    let s=0;for(let i=0;i<n;i++)s+=a[i]*a[i];return s;
}`;

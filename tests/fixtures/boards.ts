import { applyMove } from '../../src/shared/puzzle';

export function solution(board: number): number[] {
  let best: number[] | undefined;
  for(let mask=0;mask<65536;mask++) {
    let remaining=board;const cells:number[]=[];
    for(let i=0;i<16;i++) if(mask & (1<<i)){remaining=applyMove(remaining,i,4);cells.push(i);}
    if(remaining===0 && (!best || cells.length<best.length)) best=cells;
  }
  if(!best) throw new Error('Unsolvable fixture');
  return best;
}

export function symmetries(board: number): number[] {
  let matrix=Array.from({length:4},(_,r)=>Array.from({length:4},(_,c)=>(board>>(r*4+c))&1));
  const result:number[]=[];
  const pack=(m:number[][])=>m.flat().reduce((b,bit,i)=>b|(bit<<i),0);
  for(let i=0;i<4;i++) {
    result.push(pack(matrix),pack(matrix.map(row=>[...row].reverse())));
    matrix=matrix[0].map((_,c)=>matrix.map(row=>row[c]).reverse());
  }
  return result;
}

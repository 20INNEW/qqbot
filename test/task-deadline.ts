import test from 'node:test';
import assert from 'node:assert/strict';
import {runWithDeadline} from '../src/task-deadline.js';
test('deadline cancels lease without releasing uncooperative work',async(t)=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const c=new AbortController();let release!:()=>void,settled=false,effects=0;
 const work=runWithDeadline(async()=>{await new Promise<void>(r=>release=r);if(!c.signal.aborted)effects++;},300000,()=>c.abort()).then(()=>{settled=true;});
 t.mock.timers.tick(300000);await Promise.resolve();assert(c.signal.aborted);assert(!settled);
 release();await work;assert(settled);assert.equal(effects,0);
});
test('a task past its hard deadline is counted as overdue until it settles (#71)',async(t)=>{
 const {overdueTasks}=await import('../src/task-deadline.js');
 t.mock.timers.enable({apis:['setTimeout']});
 let release!:()=>void;const before=overdueTasks();
 const work=runWithDeadline(()=>new Promise<void>(r=>release=r),300000,()=>{});
 t.mock.timers.tick(299999);assert.equal(overdueTasks(),before);
 t.mock.timers.tick(1);assert.equal(overdueTasks(),before+1,'visible in /health while it still holds the queue');
 release();await work;assert.equal(overdueTasks(),before);
});

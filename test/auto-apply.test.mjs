import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeepSeekResearch } from '../src/deepseek.mjs';

const answers = Object.fromEntries(['what', 'why', 'next'].map((key) => [key, { bullets: ['Check the source first.', 'Start with a small test.'], explanation: 'A short explanation.' }]));
const project = { id: 'project-1', name: 'Pennywise', description: 'Paper trading.', profile: { what: 'A paper-trading app.', uses: 'Python and SQLite.' } };

function researchResponse() {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({ summary: 'A saved source.', answers, recommendations: [{ project: 'Pennywise', application: 'Add a risk warning to the report.' }] }) } }],
    usage: { prompt_tokens: 100, completion_tokens: 50, prompt_cache_hit_tokens: 0 },
  });
}

// Apply plans are made only when the owner presses "Apply this", so the summary is never held up (owner, 25 Dec 2026).
test('a matched post gets its summary from one call, with no apply plan',async()=>{
  let calls=0;const usage=[];
  const research=createDeepSeekResearch({apiKey:'test-key',approved:true,getProjects:()=>[project],onUsage:async record=>usage.push(record),fetcher:async()=>{calls+=1;return researchResponse();}});
  const result=await research({job:{id:'video-1',url:'https://www.instagram.com/p/Video1/'},transcript:'Synthetic source text explains a useful technique with enough content for analysis.'});
  assert.equal(calls,1);assert.equal(usage.length,1);assert.equal(result.recommendations.length,1);assert.equal(result.autoApplyPlans,undefined);
});

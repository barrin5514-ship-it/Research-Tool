import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAnswers,validBullet} from '../public/answer-format.mjs';
import {answerSections,resultAnswers} from '../public/result-view.mjs';
const sample=()=>Object.fromEntries(['what','why','next'].map(key=>[key,{bullets:['The video describes a possible tool to try.','Its benefits have not been checked yet.'],explanation:`The longer ${key} explanation stays available in full.`}]));
test('direct model bullets and all longer explanations survive unchanged',()=>{
 const answers=sample();answers.what.bullets.push('Read its source before deciding.');
 assert.deepEqual(normalizeAnswers(answers),answers);assert.deepEqual(answerSections({result:{answers}}),answers);
 assert.deepEqual(resultAnswers({result:{answers}}),Object.fromEntries(Object.entries(answers).map(([key,value])=>[key,value.explanation])));
});
test('a wordy bullet or a technical word no longer hides all three answers; paragraphs still do not count',()=>{
 for(const value of [Array(30).fill('word').join(' '),'Developers can use an API to add models.','It has GPT 5. Claude too.'])assert.equal(validBullet(value),true);
 for(const value of [Array(31).fill('word').join(' '),'First line\nSecond line',''])assert.equal(validBullet(value),false);
 // An older result, whose answers were set aside, shows them without a new paid call.
 const saved=sample();saved.what.bullets=['Developers can use an API to add models to apps.'];assert.deepEqual(answerSections({result:{summary:'x',savedAnswerDetails:saved}}),saved);
 for(const count of [0,6]){const value=sample();value.what.bullets=Array(count).fill('One short sentence.');assert.equal(normalizeAnswers(value),undefined);}
 const missing=sample();delete missing.next.explanation;assert.equal(normalizeAnswers(missing),undefined);
});
test('older saved records keep their full paragraphs without inventing model-written bullets',()=>{
 const video={result:{summary:'An earlier saved explanation.',recommendations:[]}};
 const original=JSON.stringify(video);const displayed=answerSections(video);
 assert.equal(displayed,undefined);assert.equal(JSON.stringify(video),original);
});

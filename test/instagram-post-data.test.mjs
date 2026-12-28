// Reading Instagram's own item list for one post.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { postItemList } from '../src/instagram-post-data.mjs';
import { readSavedPage } from '../src/saved-page.mjs';
import { cdn, photo, video, single, carousel, pageBlock } from './fixtures/instagram-post.mjs';

test('a single video is one video item, using its largest video file', () => {
  const list = postItemList([pageBlock(single('Vid01', video('v')))], 'Vid01');
  assert.equal(list.itemCount, 1);
  assert.equal(list.postType, 'video');
  assert.deepEqual(list.items.map(item => [item.position, item.kind, item.url, item.hasAudio]), [[1, 'video', cdn('v-best.mp4'), true]]);
});

test('a carousel keeps every item in Instagram\'s order, pictures and videos alike', () => {
  const list = postItemList([pageBlock(carousel('Car01', [photo('a'), video('b'), photo('c')]))], 'Car01');
  assert.equal(list.itemCount, 3);
  assert.equal(list.postType, 'carousel');
  assert.deepEqual(list.items.map(item => item.kind), ['image', 'video', 'image']);
  // The full-shape picture wins over a larger square crop.
  assert.deepEqual(list.items.map(item => item.url), [cdn('a-full.jpg'), cdn('b-best.mp4'), cdn('c-full.jpg')]);
});

test('a carousel whose stated count and listed items disagree is not trusted', () => {
  const broken = { ...carousel('Car02', [photo('a'), photo('b')]), carousel_media_count: 4 };
  assert.equal(postItemList([pageBlock(broken)], 'Car02'), null);
  assert.equal(postItemList([pageBlock({ ...broken, carousel_media_count: null })], 'Car02'), null);
});

test('only the asked-for post counts: other posts and lookalike data are ignored', () => {
  const other = pageBlock(single('Other1', photo('x')));
  assert.equal(postItemList([other], 'Wanted1'), null);
  // The same code outside Instagram's post answer is not the post's own item list.
  assert.equal(postItemList([JSON.stringify({ related: [single('Wanted1', photo('y'))] })], 'Wanted1'), null);
  const list = postItemList([other, pageBlock(single('Wanted1', video('w'))), 'not json'], 'Wanted1');
  assert.deepEqual(list.items.map(item => item.url), [cdn('w-best.mp4')]);
});

test('a file address outside Instagram\'s own media servers is refused', () => {
  const odd = single('Odd01', photo('a'));
  odd.image_versions2.candidates = [{ url: 'https://example.com/a.jpg', width: 1080, height: 1350 }];
  assert.equal(postItemList([pageBlock(odd)], 'Odd01').items[0].url, null);
});

test('the post page reader hands back Instagram\'s own item list', async () => {
  const block = pageBlock(carousel('Page01', [photo('a'), photo('b')]));
  const cdp = {
    on: () => () => {},
    send: async (method, params = {}) => {
      if (method === 'Target.createTarget') return { targetId: 'target' };
      if (method === 'Target.attachToTarget') return { sessionId: 'own' };
      if (method !== 'Runtime.evaluate') return {};
      // A page with no "main article", like today's real post pages.
      const value = vm.runInNewContext(params.expression, {
        location: { origin: 'https://www.instagram.com', pathname: '/p/Page01/' }, URL,
        document: { title: 'Post', body: { innerText: 'A normal post' }, querySelector: () => null,
          querySelectorAll: selector => selector.includes('application/json') ? [{ textContent: block }] : [] },
      });
      return { result: { value } };
    },
  };
  const meta = await readSavedPage({ browserPath: 'installed', profile: 'p', postUrl: 'https://www.instagram.com/p/Page01/', wait: async () => {}, startBrowser: async () => ({ cdp, stop: async () => {} }) });
  assert.equal(meta.itemList?.itemCount, 2);
  assert.equal(meta.mediaCount, 2);
  assert.equal(meta.hasVideo, false);
});

// A reel cover is useful for display but must never be mistaken for a downloadable video.
test('a video keeps its own still cover separate from its actual file',()=>{
  const item=postItemList([pageBlock(single('Cover01',video('real')))],'Cover01').items[0];
  assert.equal(item.coverUrl,cdn('real-cover.jpg'));
  assert.equal(item.url,cdn('real-best.mp4'));
});
test('unavailable and private pages are distinguished from generic missing pictures',async()=>{
  const {missingPreviewReason}=await import('../src/saved-page.mjs');
  assert.match(missingPreviewReason({text:"Sorry, this page isn't available."},true),/unconfirmed/);
  assert.match(missingPreviewReason({text:'This account is private'}),/private account/);
  assert.match(missingPreviewReason({text:''}),/No thumbnail/);
});

// A recommended video on an error screen must never supply another post's cover.
test('missing-page titles and engagement counts are not post captions',async()=>{
  const {previewTitle}=await import('../public/add-links.mjs');
  const {captionText}=await import('../src/post-enrichment.mjs');
  const title='Page not found • Instagram';
  const counters='22K likes, 513 comments - sample.creator on July 28, 2026';
  assert.equal(captionText(title),'');
  assert.equal(captionText(counters),'');
  assert.match(previewTitle({id:'Test01',title}),/Link needs review/);
  assert.equal(previewTitle({id:'Test01',title:counters}),'Instagram post from @sample.creator');
  const cdp={on:()=>()=>{},send:async(method,params)=>{
    if(method!=='Runtime.evaluate')return {};
    return {result:{value:params.expression.includes('application/json')?[]:{path:'/p/Test01/',article:true,hasVideo:true,pageTitle:title,text:''}}};
  }};
  await assert.rejects(readSavedPage({postUrl:'https://www.instagram.com/p/Test01/',captureThumbnail:true,wait:async()=>{},startBrowser:async()=>({cdp,stop:async()=>{}})}),
    error=>error.code==='POST_UNAVAILABLE'&&!error.removalNotice);
});

// An unrelated page picture must not be fetched just because verification is running.
test('cover-only verification ignores page pictures outside the matched post',async()=>{
  let attempted=false;
  const cdp={on:()=>()=>{},send:async(method,params)=>{
    if(method!=='Runtime.evaluate')return {};
    if(params.expression.includes('new Image()'))attempted=true;
    return {result:{value:params.expression.includes('application/json')?[]:
      {path:'/p/Test01/',article:true,thumbnailUrl:cdn('suggestion.jpg'),text:''}}};
  }};
  const meta=await readSavedPage({postUrl:'https://www.instagram.com/p/Test01/',captureThumbnail:'cover-only',
    wait:async()=>{},startBrowser:async()=>({cdp,stop:async()=>{}})});
  assert.equal(attempted,false);
  assert.equal(meta.thumbnailBase64,undefined);
});

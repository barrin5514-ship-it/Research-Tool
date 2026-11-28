// Made-up Instagram data for tests, shaped like the block a real post page carries
// (checked on real pages on 2026-11-28). No real post, person or address is used.
export const cdn = name => `https://scontent-test.cdninstagram.com/v/t51/${name}?sig=fake`;

// One picture or video entry, the way Instagram lists it.
export function photo(name) {
  return {
    media_type: 1, original_width: 1080, original_height: 1350,
    image_versions2: { candidates: [
      // A bigger square crop is listed too; the full-shape picture is the one to keep.
      { url: cdn(`${name}-square.jpg`), width: 1440, height: 1440 },
      { url: cdn(`${name}-full.jpg`), width: 1080, height: 1350 },
      { url: cdn(`${name}-small.jpg`), width: 480, height: 600 },
    ] },
  };
}
export function video(name) {
  return {
    media_type: 2, original_width: 720, original_height: 1280, has_audio: true,
    // A video entry also has a still cover picture. It must never stand in for the video.
    image_versions2: { candidates: [{ url: cdn(`${name}-cover.jpg`), width: 720, height: 1280 }] },
    video_versions: [
      { url: cdn(`${name}-low.mp4`), width: 360, height: 640, type: 102 },
      { url: cdn(`${name}-best.mp4`), width: 720, height: 1280, type: 101 },
    ],
  };
}
export const single = (code, entry) => ({ ...entry, code });
export const carousel = (code, entries) => ({ code, media_type: 8, carousel_media_count: entries.length, carousel_media: entries });

// Wraps a post the way the page's <script type="application/json"> block does.
export function pageBlock(...items) {
  return JSON.stringify({ require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], ['key', {
    __bbox: { result: { data: { xdt_api__v1__media__shortcode__web_info: { items } } } },
  }]]] } }]]] });
}

// The first bytes of real files, enough for the tool to tell a picture from a video.
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
export const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src/plugin/index.js'), 'utf8');

function load({ store = {}, fetchImpl }) {
  let handler;
  global.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  global.Pebble = { registerSourceHandler: (fn) => { handler = fn; } };
  global.fetch = fetchImpl;
  eval(source);
  return { handler, store };
}

function respond() {
  const out = {};
  return {
    out,
    data: (d) => { out.data = d; },
    error: (code, msg) => { out.error = { code, msg }; },
  };
}

const track = {
  is_playing: true,
  currently_playing_type: 'track',
  item: {
    type: 'track', uri: 'spotify:track:abc', name: 'Midnight City',
    artists: [{ name: 'M83' }, { name: 'Guest' }],
    album: { name: "Hurry Up, We're Dreaming" },
  },
};
const okJson = (json) => ({ ok: true, status: 200, json: async () => json });

test('serves title/artist/album/playing for the current track', async () => {
  const { handler } = load({
    store: { spotify_token: 'tok', spotify_token_expiry: String(Date.now() + 3600e3) },
    fetchImpl: async (url, opts) => {
      assert.match(url, /api\.spotify\.com\/v1\/me\/player/);
      assert.equal(opts.headers.Authorization, 'Bearer tok');
      return okJson(track);
    },
  });
  const r = respond();
  await handler({ category: 'music', item: 'track' }, r);
  const inst = r.out.data.instances[0];
  assert.equal(inst.instanceId, 'spotify:track:abc');
  assert.equal(inst.properties.title.longText.text, 'Midnight City');
  assert.equal(inst.properties.artist.longText.text, 'M83, Guest');
  assert.equal(inst.properties.album.longText.text, "Hurry Up, We're Dreaming");
  assert.equal(inst.properties.playing.boolean.value, true);
});

test('nothing playing (204) gives no instances', async () => {
  const { handler } = load({
    store: { spotify_token: 'tok', spotify_token_expiry: String(Date.now() + 3600e3) },
    fetchImpl: async () => ({ ok: false, status: 204, json: async () => null }),
  });
  const r = respond();
  await handler({ category: 'music', item: 'track' }, r);
  assert.deepEqual(r.out.data.instances, []);
});

test('no token gives no instances and does not fetch', async () => {
  const { handler } = load({
    fetchImpl: async () => { throw new Error('should not fetch'); },
  });
  const r = respond();
  await handler({ category: 'music', item: 'track' }, r);
  assert.deepEqual(r.out.data.instances, []);
});

test('expired token refreshes first and saves the new token', async () => {
  const calls = [];
  const { handler, store } = load({
    store: {
      spotify_token: 'old', spotify_token_expiry: String(Date.now() - 1000),
      spotify_refresh_token: 'refresh1', spotify_client_id: 'client1',
    },
    fetchImpl: async (url, opts) => {
      calls.push(url);
      if (url.includes('accounts.spotify.com')) {
        assert.match(opts.body, /grant_type=refresh_token/);
        assert.match(opts.body, /refresh_token=refresh1/);
        return okJson({ access_token: 'new', expires_in: 3600, refresh_token: 'refresh2' });
      }
      assert.equal(opts.headers.Authorization, 'Bearer new');
      return okJson(track);
    },
  });
  const r = respond();
  await handler({ category: 'music', item: 'track' }, r);
  assert.equal(r.out.data.instances[0].properties.title.longText.text, 'Midnight City');
  assert.equal(store.spotify_token, 'new');
  assert.equal(store.spotify_refresh_token, 'refresh2');
  assert.equal(calls.length, 2);
});

test('episode uses the show as artist', async () => {
  const { handler } = load({
    store: { spotify_token: 'tok', spotify_token_expiry: String(Date.now() + 3600e3) },
    fetchImpl: async () => okJson({
      is_playing: false, currently_playing_type: 'episode',
      item: { type: 'episode', uri: 'spotify:episode:x', name: 'Ep 1', show: { name: 'Some Show' } },
    }),
  });
  const r = respond();
  await handler({ category: 'music', item: 'track' }, r);
  const inst = r.out.data.instances[0];
  assert.equal(inst.properties.artist.longText.text, 'Some Show');
  assert.equal(inst.properties.playing.boolean.value, false);
  assert.equal(inst.properties.playing.shortText.text, 'Paused');
});

test('rejects other sources', async () => {
  const { handler } = load({ fetchImpl: async () => okJson(track) });
  const r = respond();
  await handler({ category: 'weather', item: 'location' }, r);
  assert.equal(r.out.error.code, 'INVALID_REQUEST');
});

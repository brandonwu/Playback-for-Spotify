// Spotify now-playing plugin: serves the current track as `music/track`, the
// same category/item the built-in music plugin uses, so watchfaces can show
// the song title and artist without their own Spotify login.
//
// Auth is shared with the watchapp: PKJS and this plugin share localStorage,
// so the token saved from the settings page (manual token paste) is the one
// used here, including refresh. Log in once in Playback's settings and both
// the app and any watchface reading this source work.

var TOKEN_KEY = 'spotify_token';
var EXPIRY_KEY = 'spotify_token_expiry';
var REFRESH_KEY = 'spotify_refresh_token';
var CLIENT_ID_KEY = 'spotify_client_id';

var PLAYER_URL = 'https://api.spotify.com/v1/me/player?additional_types=episode';
var TOKEN_URL = 'https://accounts.spotify.com/api/token';
var REFRESH_SEC = 15;

function saveToken(token, expiresIn, clientId, refreshToken) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(EXPIRY_KEY, String(Date.now() + expiresIn * 1000));
  if (clientId) localStorage.setItem(CLIENT_ID_KEY, clientId);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
}

function tokenExpired() {
  var expiry = parseInt(localStorage.getItem(EXPIRY_KEY) || '0', 10);
  return !expiry || Date.now() > expiry;
}

async function refreshToken() {
  var refresh = localStorage.getItem(REFRESH_KEY);
  var clientId = localStorage.getItem(CLIENT_ID_KEY);
  if (!refresh || !clientId) return null;
  var response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=refresh_token' +
      '&refresh_token=' + encodeURIComponent(refresh) +
      '&client_id=' + encodeURIComponent(clientId),
  });
  if (!response.ok) {
    console.log('[spotify-plugin] Token refresh failed: HTTP ' + response.status);
    return null;
  }
  var data = await response.json();
  saveToken(data.access_token, data.expires_in, clientId, data.refresh_token);
  return data.access_token;
}

async function fetchPlayer(token) {
  return fetch(PLAYER_URL, { headers: { Authorization: 'Bearer ' + token } });
}

// Returns the /me/player JSON, or null when nothing is playing / not logged in.
async function currentPlayback() {
  var token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    console.log('[spotify-plugin] No Spotify token; log in via Playback settings');
    return null;
  }
  if (tokenExpired()) token = (await refreshToken()) || token;
  var response = await fetchPlayer(token);
  if (response.status === 401) {
    token = await refreshToken();
    if (!token) return null;
    response = await fetchPlayer(token);
  }
  if (response.status === 204) return null; // no active device / nothing playing
  if (!response.ok) {
    console.log('[spotify-plugin] Player request failed: HTTP ' + response.status);
    return null;
  }
  return response.json();
}

function text(value) {
  var s = String(value || '');
  return { shortText: { text: s }, longText: { text: s } };
}

function trackInstance(playback) {
  var item = playback && playback.item;
  if (!item) return null;
  var artist = '';
  var album = '';
  if (playback.currently_playing_type === 'episode' || item.type === 'episode') {
    artist = (item.show && (item.show.name || item.show.publisher)) || '';
    album = artist;
  } else {
    artist = (item.artists || []).map(function (a) { return a.name; }).join(', ');
    album = (item.album && item.album.name) || '';
  }
  var playing = !!playback.is_playing;
  return {
    instanceId: item.uri || 'current',
    properties: {
      name: text(item.name),
      title: text(item.name),
      artist: text(artist),
      album: text(album),
      playing: {
        boolean: { value: playing },
        shortText: { text: playing ? 'Playing' : 'Paused' },
      },
    },
  };
}

Pebble.registerSourceHandler(async function (request, respond) {
  if (!request || request.category !== 'music' || request.item !== 'track') {
    respond.error('INVALID_REQUEST', 'Unsupported Spotify source.');
    return;
  }
  var instance = null;
  try {
    instance = trackInstance(await currentPlayback());
  } catch (e) {
    console.log('[spotify-plugin] ' + e);
  }
  respond.data({
    validUntilMs: Date.now() + REFRESH_SEC * 1000,
    instances: instance ? [instance] : [],
  });
});

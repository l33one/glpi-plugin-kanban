'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { getOrderedStatusEntries } = require('../../public/js/kanban.utils.js');

const nativeStatuses = {
   1: { name: 'New' },
   2: { name: 'Assigned' },
   3: { name: 'Planned' },
   4: { name: 'Pending' },
   5: { name: 'Solved' },
   6: { name: 'Closed' },
};

function ids(entries) {
   return entries.map(([id]) => id);
}

// Regression for #5: Object.entries() enumerates integer-like keys in numeric
// order, so the board ignored the order configured by the administrator.
test('respects the configured order instead of the numeric key order', () => {
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [4, 3, 1, 2, 5, 6])), [
      '4',
      '3',
      '1',
      '2',
      '5',
      '6',
   ]);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [6, 5, 4, 3, 2, 1])), [
      '6',
      '5',
      '4',
      '3',
      '2',
      '1',
   ]);
});

// GLPI 11 adds the approval status (10). It is not in the order saved by an
// installation upgraded from GLPI 10, but it must still get a column.
test('appends statuses missing from the configured order', () => {
   const statuses = { ...nativeStatuses, 10: { name: 'Approval' } };

   assert.deepEqual(ids(getOrderedStatusEntries(statuses, [2, 1])), ['2', '1', '3', '4', '5', '6', '10']);
   assert.deepEqual(ids(getOrderedStatusEntries(statuses, [1, 2, 3, 4, 5, 6])), [
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '10',
   ]);
});

test('falls back to the native order when no order is configured', () => {
   const expected = ['1', '2', '3', '4', '5', '6'];

   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, undefined)), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, null)), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, 'not-an-array')), expected);
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [])), expected);
});

test('ignores duplicate and unknown ids in the configured order', () => {
   assert.deepEqual(ids(getOrderedStatusEntries(nativeStatuses, [1, 1, 99, 2, '2'])), [
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
   ]);
});

test('handles an empty board without throwing', () => {
   assert.deepEqual(getOrderedStatusEntries({}, [1, 2]), []);
   assert.deepEqual(getOrderedStatusEntries(undefined, [1, 2]), []);
});

test('returns the status objects untouched', () => {
   const entries = getOrderedStatusEntries(nativeStatuses, [2]);
   const index = entries.findIndex(([id]) => id === '2');

   assert.equal(entries[index][1], nativeStatuses[2]);
   assert.deepEqual(Object.keys(nativeStatuses), ['1', '2', '3', '4', '5', '6']);
});

// --- CSRF-safe POST client -------------------------------------------------
// GLPI consumes the CSRF token on every POST and answers with the next one.
// Saving a view used to fail with a generic "Error" (core HTML 403 in the
// access-errors log) once the cached token was dead, with no recovery.

const { parseApiResponse, createApiPoster } = require('../../public/js/kanban.utils.js');

function fakeResponse(status, body) {
   return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
   };
}

function makePoster(fetchFn, initialToken = 'token-1') {
   const state = { token: initialToken, refreshes: 0 };
   const post = createApiPoster({
      fetchFn,
      apiUrl: '/api.php',
      getToken: () => state.token,
      setToken: token => { state.token = token; },
      refreshToken: async () => { state.refreshes++; state.token = 'token-fresh'; },
   });
   return { post, state };
}

test('parseApiResponse tolerates the BOM and rejects HTML error pages', () => {
   assert.deepEqual(parseApiResponse('\uFEFF{"success":true}'), { success: true });
   assert.equal(parseApiResponse('<html>Access denied</html>'), null);
   assert.equal(parseApiResponse(''), null);
});

test('poster sends the cached token and rotates it from the answer', async () => {
   const seen = [];
   const { post, state } = makePoster(async (url, options) => {
      seen.push(options.body.get('_glpi_csrf_token'));
      return fakeResponse(200, JSON.stringify({ success: true, csrf_token: 'token-2' }));
   });

   await post(new URLSearchParams({ action: 'save_preset', name: 'Mine' }));
   assert.deepEqual(seen, ['token-1']);
   assert.equal(state.token, 'token-2');
});

test('poster serializes overlapping writes so they never share a token', async () => {
   const seen = [];
   let releaseFirst;
   const { post } = makePoster((url, options) => {
      seen.push(options.body.get('_glpi_csrf_token'));
      if (seen.length === 1) {
         return new Promise(resolve => {
            releaseFirst = () => resolve(fakeResponse(200, '{"success":true,"csrf_token":"token-2"}'));
         });
      }
      return Promise.resolve(fakeResponse(200, '{"success":true,"csrf_token":"token-3"}'));
   });

   const first = post(new URLSearchParams({ action: 'update_ticket_status' }));
   const second = post(new URLSearchParams({ action: 'save_preset' }));
   await new Promise(resolve => setImmediate(resolve));
   // The second write must wait: posting now would reuse the spent token.
   assert.deepEqual(seen, ['token-1']);
   releaseFirst();
   await Promise.all([first, second]);
   assert.deepEqual(seen, ['token-1', 'token-2']);
});

test('poster renews a dead token and retries once after a core 403', async () => {
   const seen = [];
   const { post, state } = makePoster(async (url, options) => {
      seen.push(options.body.get('_glpi_csrf_token'));
      if (seen.length === 1) {
         return fakeResponse(403, '<html>The action you have requested is not allowed.</html>');
      }
      return fakeResponse(200, '{"success":true,"result":{"success":true},"csrf_token":"token-3"}');
   });

   const data = await post(new URLSearchParams({ action: 'save_preset', name: 'Mine' }));
   assert.equal(data.result.success, true);
   assert.equal(state.refreshes, 1);
   assert.deepEqual(seen, ['token-1', 'token-fresh']);
   assert.equal(state.token, 'token-3');
});

test('poster surfaces the plugin JSON error without retrying', async () => {
   let calls = 0;
   const { post, state } = makePoster(async () => {
      calls++;
      return fakeResponse(403, '{"success":false,"error":"Permission denied","csrf_token":"token-2"}');
   });

   await assert.rejects(
      post(new URLSearchParams({ action: 'save_preset' })),
      /Permission denied/
   );
   assert.equal(calls, 1);
   assert.equal(state.refreshes, 0);
   assert.equal(state.token, 'token-2');
});

test('poster gives up with a useful message after the single retry', async () => {
   const { post } = makePoster(async () => fakeResponse(403, '<html>denied</html>'));

   await assert.rejects(
      post(new URLSearchParams({ action: 'save_preset' })),
      /HTTP 403.*Reload the page/
   );
});

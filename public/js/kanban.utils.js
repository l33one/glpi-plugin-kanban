/**
 * -------------------------------------------------------------------------
 * GLPI Kanban Plugin
 * -------------------------------------------------------------------------
 *
 * Pure helpers of the Kanban board.
 *
 * This file has no DOM dependency: the browser loads it before kanban.js and
 * the Node test runner requires it directly, so the board behaviour can be
 * covered without a browser.
 *
 * @package   Plugin Kanban
 * @author    Leewan Meneses
 * @license   GPL-2.0+
 * -------------------------------------------------------------------------
 */
(function (root, factory) {
   const api = factory();
   if (typeof module === 'object' && module.exports) {
      module.exports = api;
   } else {
      root.KanbanUtils = api;
   }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
   'use strict';

   /**
    * Order the statuses for the board columns.
    *
    * The configured order is a list of status ids. Ids that do not exist in
    * `statuses` are ignored, duplicates never repeat a column, and statuses
    * missing from the order (a status added by a newer GLPI) are appended in
    * native order so they never disappear from the board.
    *
    * @param {Object} statuses Map of status id => status data
    * @param {Array}  order    Configured status id order
    * @returns {Array<Array>}  List of [id, status] pairs
    */
   function getOrderedStatusEntries(statuses, order) {
      const source = statuses || {};
      const configured = Array.isArray(order) ? order : [];
      const entries = [];
      const seen = new Set();

      for (const rawId of configured) {
         const id = String(rawId);
         if (Object.prototype.hasOwnProperty.call(source, id) && !seen.has(id)) {
            entries.push([id, source[id]]);
            seen.add(id);
         }
      }

      for (const [id, status] of Object.entries(source)) {
         if (!seen.has(id)) {
            entries.push([id, status]);
         }
      }

      return entries;
   }


   /**
    * Parse an API answer, tolerating the UTF-8 BOM GLPI prepends to POST
    * responses. Returns null for anything that is not a JSON object, which
    * is how a core CSRF rejection (an HTML error page) shows up.
    */
   function parseApiResponse(text) {
      if (typeof text !== 'string') {
         return null;
      }
      const clean = text.replace(/^\uFEFF/, '').trim();
      if (!clean.startsWith('{')) {
         return null;
      }
      try {
         const data = JSON.parse(clean);
         return data && typeof data === 'object' ? data : null;
      } catch (e) {
         return null;
      }
   }

   /**
    * POST client for the board API, built around GLPI's single-use CSRF
    * token (GLPI >= 10.0.8): the kernel consumes the token on every POST
    * and the API answers with the next one.
    *
    * Two properties keep that chain from breaking:
    *  - POSTs are serialized through a queue. Two overlapping writes would
    *    both carry the same cached token; the first consumes it and the
    *    second is rejected by core before the plugin ever runs.
    *  - A non-JSON answer (the HTML page core returns on a CSRF failure)
    *    means the cached token was already dead. The request never reached
    *    the plugin, so nothing was mutated: fetch a fresh token and retry
    *    once, instead of leaving every later write broken until a reload.
    *
    * @param {Object} deps fetchFn, apiUrl, getToken, setToken, refreshToken
    * @returns {Function} post(body) => Promise<Object> parsed JSON answer
    */
   function createApiPoster(deps) {
      let queue = Promise.resolve();

      async function attempt(body, retried) {
         const params = new URLSearchParams(body ? body.toString() : '');
         const token = deps.getToken();
         if (token) {
            params.set('_glpi_csrf_token', token);
         } else {
            params.delete('_glpi_csrf_token');
         }

         const response = await deps.fetchFn(deps.apiUrl, {
            method: 'POST',
            body: params,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
         });
         const data = parseApiResponse(await response.text());
         if (data && data.csrf_token) {
            deps.setToken(data.csrf_token);
         }
         if (data && response.ok) {
            return data;
         }
         if (data) {
            // The plugin answered in JSON: its error is the real one and the
            // fresh token above already replaced the spent one.
            throw new Error(data.error || ('HTTP ' + response.status));
         }
         if (!retried && (response.status === 403 || response.status === 400)) {
            await deps.refreshToken();
            return attempt(body, true);
         }
         throw new Error(
            'The server rejected the request (HTTP ' + response.status + '). '
            + 'Reload the page and try again.'
         );
      }

      return function post(body) {
         const run = () => attempt(body, false);
         const result = queue.then(run, run);
         // Keep the queue alive after a failure without swallowing it for
         // the caller, who still receives the rejection on `result`.
         queue = result.catch(() => {});
         return result;
      };
   }

   return { getOrderedStatusEntries, parseApiResponse, createApiPoster };
});

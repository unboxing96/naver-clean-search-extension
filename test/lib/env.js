/* 확장 코드(src/*.js)를 Node에서 그대로 로드한다.
 * parse.js가 요구하는 DOMParser는 jsdom으로 공급.
 */
'use strict';
const path = require('path');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.DOMParser = dom.window.DOMParser;

const SRC = path.join(__dirname, '..', '..', 'src');
require(path.join(SRC, 'config.js'));
require(path.join(SRC, 'scoring.js'));
require(path.join(SRC, 'parse.js'));

if (!globalThis.NCS || !globalThis.NCS.scoreSlop) {
  throw new Error('NCS 로드 실패 — src/*.js가 globalThis에 붙지 않았습니다');
}

module.exports = globalThis.NCS;

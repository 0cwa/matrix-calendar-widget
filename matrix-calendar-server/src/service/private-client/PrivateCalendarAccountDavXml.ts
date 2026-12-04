/*
 * Copyright 2026 Matrix Calendar Widget contributors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { XMLValidator } from 'fast-xml-parser';

const RESPONSE_PATTERN =
  /<(?:([A-Za-z_][\w.-]*):)?response(?:\s[^>]*)?>[\s\S]*?<\/(?:([A-Za-z_][\w.-]*):)?response\s*>/gu;
const HREF_PATTERN =
  /<(?:[A-Za-z_][\w.-]*:)?href(?:\s[^>]*)?>([^<]*)<\/(?:[A-Za-z_][\w.-]*:)?href\s*>/gu;
const MAX_XML_BYTES = 16 * 1024 * 1024;

/**
 * Remove every multistatus response whose href is not the account principal
 * or one currently discoverable alias. Radicale lists every accepted map of
 * the app user without consulting the app user's rights, so the gateway owns
 * this filter. Returns undefined when the document cannot be handled safely.
 */
export function filterAccountDiscoveryMultistatus(
  bytes: Buffer,
  appId: string,
  allowedAliases: ReadonlySet<string>,
): Buffer | undefined {
  if (bytes.byteLength > MAX_XML_BYTES) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (XMLValidator.validate(text) !== true) return undefined;
  if (/<!\[CDATA\[|<!DOCTYPE|<!ENTITY/iu.test(text)) return undefined;

  let invalid = false;
  const filtered = text.replace(RESPONSE_PATTERN, (span, open, close) => {
    if ((open ?? '') !== (close ?? '')) {
      invalid = true;
      return span;
    }
    const hrefs = [...span.matchAll(HREF_PATTERN)];
    if (hrefs.length !== 1) {
      invalid = true;
      return span;
    }
    const path = hrefPath(hrefs[0][1]);
    if (path === undefined) return '';
    if (path === `/${appId}/`) return span;
    const segments = path.split('/');
    return segments.length === 4 &&
      segments[0] === '' &&
      segments[1] === appId &&
      segments[3] === '' &&
      allowedAliases.has(segments[2])
      ? span
      : '';
  });
  if (invalid || XMLValidator.validate(filtered) !== true) return undefined;
  return Buffer.from(filtered, 'utf8');
}

/**
 * True when every DAV href in a REPORT body stays inside one alias collection.
 * Radicale already confines multiget names to the mapped collection; this is
 * an independent gateway check.
 */
export function reportHrefsStayInAlias(
  bytes: Buffer,
  appId: string,
  alias: string,
): boolean {
  if (bytes.byteLength === 0) return true;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (XMLValidator.validate(text) !== true) return false;
  if (/<!\[CDATA\[|<!DOCTYPE|<!ENTITY/iu.test(text)) return false;
  const prefix = `/${appId}/${alias}/`;
  for (const match of text.matchAll(HREF_PATTERN)) {
    const path = hrefPath(match[1]);
    if (path === undefined || !path.startsWith(prefix)) return false;
    const leaf = path.slice(prefix.length);
    if (leaf.includes('/')) return false;
  }
  return true;
}

function hrefPath(rawHref: string): string | undefined {
  try {
    const href = decodeXmlText(rawHref.trim());
    // Intentional validation of raw control characters in DAV hrefs.
    // eslint-disable-next-line no-control-regex
    if (!href || /[\\\u0000-\u001f\u007f]/u.test(href)) return undefined;
    const url = new URL(href, 'https://gateway.invalid');
    if (url.search || url.hash) return undefined;
    const raw = href.startsWith('/')
      ? href
      : url.origin === 'https://gateway.invalid'
        ? undefined
        : url.pathname;
    if (raw === undefined || raw.includes('//')) return undefined;
    const path = raw.startsWith('/') ? raw : url.pathname;
    const segments = path.split('/');
    for (const segment of segments) {
      const decoded = decodeURIComponent(segment);
      if (decoded === '.' || decoded === '..' || decoded.includes('/')) {
        return undefined;
      }
    }
    return path;
  } catch {
    return undefined;
  }
}

function decodeXmlText(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|apos|#(\d{1,7})|#x([0-9a-f]{1,6}));/giu,
    (entity, decimal: string | undefined, hex: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number(decimal));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      return (
        {
          '&amp;': '&',
          '&lt;': '<',
          '&gt;': '>',
          '&quot;': '"',
          '&apos;': "'",
        }[entity.toLowerCase()] ?? entity
      );
    },
  );
}

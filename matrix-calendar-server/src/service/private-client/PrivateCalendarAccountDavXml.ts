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

const HREF_PATTERN =
  /<(?:[A-Za-z_][\w.-]*:)?href(?:\s[^>]*)?>([^<]*)<\/(?:[A-Za-z_][\w.-]*:)?href\s*>/gu;
const XML_TOKEN_PATTERN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<((?:[A-Za-z_][\w.-]*:)?[A-Za-z_][\w.-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?\s*>|<\/((?:[A-Za-z_][\w.-]*:)?[A-Za-z_][\w.-]*)\s*>/gu;
// One start, end, or empty-element tag with optional quoted attributes.
const TAG_PATTERN =
  /<(\/)?(?:([A-Za-z_][\w.-]*):)?([A-Za-z_][\w.-]*)((?:\s+[^\s=<>/"']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/)?>/gu;
const XML_DECLARATION_PATTERN = /^\s*<\?xml\s[^?<>]*\?>/u;
const MAX_XML_BYTES = 16 * 1024 * 1024;

type OpenElement = Readonly<{
  qualifiedName: string;
  localName: string;
  start: number;
  contentStart: number;
}>;

type ResponseScan = {
  start: number;
  directHrefs: string[];
  nestedHrefs: { start: number; end: number; text: string }[];
};

/**
 * Remove every multistatus response whose own href is not the account
 * principal or one currently discoverable alias. Radicale lists every
 * accepted map of the app user without consulting the app user's rights, so
 * the gateway owns this filter.
 *
 * A kept response may carry property hrefs (current-user-principal,
 * calendar-home-set, principal-URL, principal-collection-set, owner, and
 * CS:source). Those stay only when they name the server root, the principal,
 * or a discoverable alias; any other property href element is removed so no
 * other path or external URL leaves the gateway. Returns undefined when the
 * document cannot be handled safely.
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
  // Comments, CDATA, DTDs, and processing instructions could hide markup
  // from the tag scan below; Radicale emits none of them.
  const body = text.replace(XML_DECLARATION_PATTERN, (declaration) =>
    ' '.repeat(declaration.length),
  );
  if (/<[!?]/u.test(body)) return undefined;

  const removals = scanDiscoveryMultistatus(body, appId, allowedAliases);
  if (!removals) return undefined;
  let filtered = '';
  let cursor = 0;
  for (const [start, end] of removals) {
    filtered += text.slice(cursor, start);
    cursor = end;
  }
  filtered += text.slice(cursor);
  if (XMLValidator.validate(filtered) !== true) return undefined;
  return Buffer.from(filtered, 'utf8');
}

/**
 * Return the ordered, non-overlapping [start, end) spans to delete: whole
 * unauthorized responses and unauthorized property href elements inside kept
 * responses. Undefined means the structure is not a plain DAV multistatus.
 */
function scanDiscoveryMultistatus(
  body: string,
  appId: string,
  allowedAliases: ReadonlySet<string>,
): [number, number][] | undefined {
  const principal = `/${appId}/`;
  const isAccountPath = (path: string | undefined): boolean => {
    if (path === undefined) return false;
    if (path === principal) return true;
    const segments = path.split('/');
    return (
      segments.length === 4 &&
      segments[0] === '' &&
      segments[1] === appId &&
      segments[3] === '' &&
      allowedAliases.has(segments[2])
    );
  };

  const removals: [number, number][] = [];
  const stack: OpenElement[] = [];
  let response: ResponseScan | undefined;
  let tags = 0;
  let sawRoot = false;

  for (const match of body.matchAll(TAG_PATTERN)) {
    tags += 1;
    const [tag, closing, prefix, localName, , empty] = match;
    const start = match.index;
    const end = start + tag.length;
    const qualifiedName = prefix ? `${prefix}:${localName}` : localName;
    const parent = stack.at(-1);

    if (closing) {
      if (empty || parent?.qualifiedName !== qualifiedName) return undefined;
      stack.pop();
      if (localName === 'href') {
        const value = body.slice(parent.contentStart, start);
        if (!response) return undefined;
        if (stack.length === 2) {
          response.directHrefs.push(value);
        } else {
          response.nestedHrefs.push({ start: parent.start, end, text: value });
        }
      } else if (localName === 'response' && stack.length === 1) {
        if (!response || response.directHrefs.length === 0) return undefined;
        if (
          !response.directHrefs.every((href) => isAccountPath(hrefPath(href)))
        ) {
          removals.push([response.start, end]);
        } else {
          for (const nested of response.nestedHrefs) {
            // Radicale emits <href /> for an unset CS:source; it names nothing.
            if (nested.text.trim() === '') continue;
            const path = hrefPath(nested.text);
            if (path !== '/' && !isAccountPath(path)) {
              removals.push([nested.start, nested.end]);
            }
          }
        }
        response = undefined;
      }
      continue;
    }

    if (parent?.localName === 'href') return undefined;
    if (!parent) {
      if (sawRoot || localName !== 'multistatus') return undefined;
      sawRoot = true;
    }
    if (localName === 'response') {
      if (stack.length !== 1 || empty) return undefined;
      response = { start, directHrefs: [], nestedHrefs: [] };
    } else if (localName === 'href' && !response) {
      return undefined;
    }
    if (empty) {
      if (localName === 'href' && response) {
        if (stack.length === 2) response.directHrefs.push('');
        else response.nestedHrefs.push({ start, end, text: '' });
      }
      continue;
    }
    stack.push({ qualifiedName, localName, start, contentStart: end });
  }

  // Every markup start must have been one recognised tag.
  const markup = body.split('<').length - 1;
  if (!sawRoot || stack.length !== 0 || response || markup !== tags) {
    return undefined;
  }
  return removals;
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
  const body = text.replace(XML_DECLARATION_PATTERN, (declaration) =>
    ' '.repeat(declaration.length),
  );
  if (hasCommentOrProcessingInstructionInsideHref(body)) return false;
  const prefix = `/${appId}/${alias}/`;
  for (const match of text.matchAll(HREF_PATTERN)) {
    const path = hrefPath(match[1]);
    if (path === undefined || !path.startsWith(prefix)) return false;
    const leaf = path.slice(prefix.length);
    if (leaf.includes('/')) return false;
  }
  return true;
}

/** XML comments and PIs are valid XML but cannot contribute to a DAV href. */
function hasCommentOrProcessingInstructionInsideHref(xml: string): boolean {
  const stack: string[] = [];
  for (const match of xml.matchAll(XML_TOKEN_PATTERN)) {
    const token = match[0];
    if (token.startsWith('<!--') || token.startsWith('<?')) {
      if (stack.some((name) => name.split(':').at(-1) === 'href')) return true;
      continue;
    }
    const opening = match[1];
    const closing = match[2];
    if (closing) {
      if (stack.pop() !== closing) return true;
    } else if (opening && !/\/\s*>$/u.test(token)) {
      stack.push(opening);
    }
  }
  return stack.length !== 0;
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

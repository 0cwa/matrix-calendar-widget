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

import { XMLParser } from 'fast-xml-parser';
import {
  cancelDavResponse,
  readBoundedDavResponse,
} from './BoundedDavResponse';
import { CalDavCredentialProvider } from './CalDavCredentialProvider';

export type DiscoveredCalDavCalendar = {
  href: string;
  rawHref?: string;
  displayName?: string;
  description?: string;
  color?: string;
  components?: string[];
  readOnly?: boolean;
  /** Resolved DAV:owner principal URL; absent for Radicale incoming shares. */
  ownerUrl?: string;
};

export type CalDavDiscoveryResult = {
  principalUrl: string;
  calendarHomeUrl: string;
  calendars: DiscoveredCalDavCalendar[];
};

export class CalDavDiscoveryError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly url?: string,
  ) {
    super(message);
    this.name = 'CalDavDiscoveryError';
  }
}

const UNSAFE_DISCOVERY_URL_ERROR = 'CalDAV discovery returned an unsafe URL';
const DISCOVERY_REDIRECT_ERROR = 'CalDAV discovery request was redirected';

type DavNode = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});

const namespaceAwareParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});

const PRINCIPAL_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:current-user-principal/>
  </D:prop>
</D:propfind>`;

const HOME_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <C:calendar-home-set/>
  </D:prop>
</D:propfind>`;

const CALENDARS_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind
  xmlns:D="DAV:"
  xmlns:C="urn:ietf:params:xml:ns:caldav"
  xmlns:A="http://apple.com/ns/ical/"
>
  <D:prop>
    <D:resourcetype/>
    <D:displayname/>
    <C:calendar-description/>
    <D:current-user-privilege-set/>
    <C:supported-calendar-component-set/>
    <A:calendar-color/>
    <D:owner/>
  </D:prop>
</D:propfind>`;

function createCalendarBody(displayName: string): string {
  return `<?xml version="1.0" encoding="utf-8" ?>
<C:mkcalendar xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:">
  <D:set>
    <D:prop>
      <D:displayname>${escapeXmlText(displayName)}</D:displayname>
      <C:supported-calendar-component-set>
        <C:comp name="VEVENT"/>
      </C:supported-calendar-component-set>
    </D:prop>
  </D:set>
</C:mkcalendar>`;
}

function renameCalendarBody(displayName: string): string {
  return `<?xml version="1.0" encoding="utf-8" ?>
<D:propertyupdate xmlns:D="DAV:">
  <D:set>
    <D:prop>
      <D:displayname>${escapeXmlText(displayName)}</D:displayname>
    </D:prop>
  </D:set>
</D:propertyupdate>`;
}

function updateCalendarDescriptionBody(description: string): string {
  const property =
    description.length === 0
      ? `<D:remove><D:prop><C:calendar-description/></D:prop></D:remove>`
      : `<D:set><D:prop><C:calendar-description>${escapeXmlText(description)}</C:calendar-description></D:prop></D:set>`;

  return `<?xml version="1.0" encoding="utf-8" ?>
<D:propertyupdate xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  ${property}
</D:propertyupdate>`;
}

function updateCalendarColorBody(color: string): string {
  const property =
    color.length === 0
      ? `<D:remove><D:prop><A:calendar-color/></D:prop></D:remove>`
      : `<D:set><D:prop><A:calendar-color>${escapeXmlText(color)}</A:calendar-color></D:prop></D:set>`;

  return `<?xml version="1.0" encoding="utf-8" ?>
<D:propertyupdate xmlns:D="DAV:" xmlns:A="http://apple.com/ns/ical/">
  ${property}
</D:propertyupdate>`;
}

export class CalDavDiscoveryClient {
  private readonly scopeBase: URL;

  constructor(
    baseUrl: string,
    private readonly credentialProvider: CalDavCredentialProvider,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.scopeBase = parseConfiguredBaseUrl(baseUrl);
  }

  async createCalendar(
    displayName: string,
    collectionName: string,
  ): Promise<DiscoveredCalDavCalendar> {
    const name = displayName.trim();
    if (!name) {
      throw new CalDavDiscoveryError('Calendar display name must not be empty');
    }
    if (
      !/^[A-Za-z0-9._-]{1,255}$/.test(collectionName) ||
      collectionName === '.' ||
      collectionName === '..'
    ) {
      throw new CalDavDiscoveryError('Calendar collection name is invalid');
    }

    const { calendarHomeUrl } = await this.discoverHome();
    const collectionBase = new URL(calendarHomeUrl);
    if (!collectionBase.pathname.endsWith('/')) {
      collectionBase.pathname = `${collectionBase.pathname}/`;
    }
    const collectionUrl = new URL(
      `${collectionName}/`,
      collectionBase,
    ).toString();

    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const headers = new Headers(credentialHeaders);
    headers.set('Content-Type', 'application/xml; charset=utf-8');

    const response = await this.sendRequest(collectionUrl, {
      method: 'MKCALENDAR',
      headers,
      body: createCalendarBody(name),
    });

    if (!response.ok) {
      throw new CalDavDiscoveryError(
        `CalDAV MKCALENDAR failed with status ${response.status}`,
        response.status,
        collectionUrl,
      );
    }

    return {
      href: collectionUrl,
      displayName: name,
      components: ['VEVENT'],
      readOnly: false,
    };
  }

  async renameCalendar(
    calendarUrl: string,
    displayName: string,
  ): Promise<void> {
    const name = displayName.trim();
    if (!name) {
      throw new CalDavDiscoveryError('Calendar display name must not be empty');
    }

    calendarUrl = this.resolveScopedHref(
      calendarUrl,
      this.scopeBase.toString(),
    );
    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const headers = new Headers(credentialHeaders);
    headers.set('Content-Type', 'application/xml; charset=utf-8');

    const response = await this.sendRequest(calendarUrl, {
      method: 'PROPPATCH',
      headers,
      body: renameCalendarBody(name),
    });

    if (!response.ok) {
      throw new CalDavDiscoveryError(
        `CalDAV PROPPATCH failed with status ${response.status}`,
        response.status,
        calendarUrl,
      );
    }

    if (response.status === 207) {
      const propertyStatus = propPatchPropertyStatus(
        await this.readXml(response),
        'displayname',
      );
      if (
        propertyStatus === undefined ||
        propertyStatus < 200 ||
        propertyStatus >= 300
      ) {
        throw new CalDavDiscoveryError(
          propertyStatus === undefined
            ? 'CalDAV PROPPATCH did not report displayname status'
            : `CalDAV PROPPATCH failed for displayname with status ${propertyStatus}`,
          propertyStatus ?? response.status,
          calendarUrl,
        );
      }
    }
  }

  async updateCalendarDescription(
    calendarUrl: string,
    description: string,
  ): Promise<void> {
    calendarUrl = this.resolveScopedHref(
      calendarUrl,
      this.scopeBase.toString(),
    );
    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const headers = new Headers(credentialHeaders);
    headers.set('Content-Type', 'application/xml; charset=utf-8');

    const response = await this.sendRequest(calendarUrl, {
      method: 'PROPPATCH',
      headers,
      body: updateCalendarDescriptionBody(description),
    });

    if (!response.ok) {
      throw new CalDavDiscoveryError(
        `CalDAV PROPPATCH failed with status ${response.status}`,
        response.status,
        calendarUrl,
      );
    }

    if (response.status === 207) {
      const propertyStatus = propPatchPropertyStatus(
        await this.readXml(response),
        'calendar-description',
      );
      if (
        propertyStatus === undefined ||
        propertyStatus < 200 ||
        propertyStatus >= 300
      ) {
        throw new CalDavDiscoveryError(
          propertyStatus === undefined
            ? 'CalDAV PROPPATCH did not report calendar-description status'
            : `CalDAV PROPPATCH failed for calendar-description with status ${propertyStatus}`,
          propertyStatus ?? response.status,
          calendarUrl,
        );
      }
    }
  }

  async updateCalendarColor(calendarUrl: string, color: string): Promise<void> {
    if (color !== '' && !/^#[\da-fA-F]{6}$/.test(color)) {
      throw new CalDavDiscoveryError(
        'Calendar color must be a six-digit hex color',
      );
    }

    calendarUrl = this.resolveScopedHref(
      calendarUrl,
      this.scopeBase.toString(),
    );
    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const headers = new Headers(credentialHeaders);
    headers.set('Content-Type', 'application/xml; charset=utf-8');

    const response = await this.sendRequest(calendarUrl, {
      method: 'PROPPATCH',
      headers,
      body: updateCalendarColorBody(color),
    });

    if (!response.ok) {
      throw new CalDavDiscoveryError(
        `CalDAV PROPPATCH failed with status ${response.status}`,
        response.status,
        calendarUrl,
      );
    }

    if (response.status === 207) {
      const propertyStatus = propPatchPropertyStatus(
        await this.readXml(response),
        'calendar-color',
      );
      if (
        propertyStatus === undefined ||
        propertyStatus < 200 ||
        propertyStatus >= 300
      ) {
        throw new CalDavDiscoveryError(
          propertyStatus === undefined
            ? 'CalDAV PROPPATCH did not report calendar-color status'
            : `CalDAV PROPPATCH failed for calendar-color with status ${propertyStatus}`,
          propertyStatus ?? response.status,
          calendarUrl,
        );
      }
    }
  }

  async deleteCalendar(calendarUrl: string): Promise<void> {
    calendarUrl = this.resolveScopedHref(
      calendarUrl,
      this.scopeBase.toString(),
    );
    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const response = await this.sendRequest(calendarUrl, {
      method: 'DELETE',
      headers: credentialHeaders,
    });

    if (!response.ok || response.status === 207) {
      throw new CalDavDiscoveryError(
        response.status === 207
          ? 'CalDAV DELETE reported member failures'
          : `CalDAV DELETE failed with status ${response.status}`,
        response.status,
        calendarUrl,
      );
    }
  }

  async discover(): Promise<CalDavDiscoveryResult> {
    const { principalUrl, calendarHomeUrl } = await this.discoverHome();
    const responses = await this.propfind(calendarHomeUrl, '1', CALENDARS_BODY);
    const calendars = responses.flatMap((response) => {
      const properties = successfulProperties(response);
      if (!isCalendarCollection(properties.resourcetype)) {
        return [];
      }

      const componentProperty = properties['supported-calendar-component-set'];
      const components = componentProperty
        ? componentNames(componentProperty)
        : undefined;

      if (components && !components.includes('VEVENT')) {
        return [];
      }

      const href = textValue(response.href);
      if (!href) {
        return [];
      }

      const calendarUrl = this.resolveScopedHref(href, calendarHomeUrl);
      const ownerHref = textValue(asNode(properties.owner)?.href);
      let ownerUrl: string | undefined;
      if (ownerHref) {
        try {
          ownerUrl = this.resolveScopedHref(ownerHref, calendarHomeUrl);
        } catch {
          // An unusable owner is treated as unknown, never as the caller.
        }
      }

      return [
        {
          href: calendarUrl,
          rawHref: href,
          displayName: textValue(properties.displayname),
          description: preservedTextValue(properties['calendar-description']),
          color: textValue(properties['calendar-color']),
          components,
          readOnly: readOnlyValue(properties['current-user-privilege-set']),
          ...(ownerUrl ? { ownerUrl } : {}),
        },
      ];
    });

    return {
      principalUrl,
      calendarHomeUrl,
      calendars,
    };
  }

  private async discoverHome(): Promise<{
    principalUrl: string;
    calendarHomeUrl: string;
  }> {
    const serviceUrl = this.scopeBase.toString();
    const principalUrl = await this.discoverHref(
      serviceUrl,
      PRINCIPAL_BODY,
      'current-user-principal',
    );

    const calendarHomeUrl = await this.discoverHref(
      principalUrl,
      HOME_BODY,
      'calendar-home-set',
    );

    return {
      principalUrl,
      calendarHomeUrl,
    };
  }

  private resolveScopedHref(href: string, relativeTo: string): string {
    assertSafeRawHref(href);

    let resolved: URL;
    try {
      resolved = new URL(href, relativeTo);
    } catch {
      throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
    }

    if (
      resolved.protocol !== this.scopeBase.protocol ||
      resolved.origin !== this.scopeBase.origin ||
      hasUrlCredentials(resolved) ||
      resolved.search !== '' ||
      resolved.hash !== '' ||
      !isPathWithinScope(resolved.pathname, this.scopeBase.pathname)
    ) {
      throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
    }

    return resolved.toString();
  }

  private async discoverHref(
    url: string,
    body: string,
    propertyName: string,
  ): Promise<string> {
    const responses = await this.propfind(url, '0', body);

    for (const response of responses) {
      const property = successfulProperties(response)[propertyName];
      const href = textValue(asNode(property)?.href);
      if (href) {
        return this.resolveScopedHref(href, url);
      }
    }

    throw new CalDavDiscoveryError(
      `CalDAV response did not include ${propertyName}`,
      undefined,
      url,
    );
  }

  private async sendRequest(url: string, init: RequestInit): Promise<Response> {
    const response = await this.fetchImpl(url, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      await cancelDavResponse(response);
      throw new CalDavDiscoveryError(DISCOVERY_REDIRECT_ERROR);
    }
    if (
      !response.ok ||
      init.method === 'MKCALENDAR' ||
      init.method === 'DELETE' ||
      (init.method === 'PROPPATCH' && response.status !== 207)
    ) {
      await cancelDavResponse(response);
    }
    return response;
  }

  private async readXml(response: Response): Promise<string> {
    try {
      const xml = await readBoundedDavResponse(response);
      if (/<!DOCTYPE\b/i.test(xml)) {
        throw new Error('Unsupported DAV document type declaration');
      }
      return xml;
    } catch {
      throw new CalDavDiscoveryError(
        'CalDAV XML response could not be read within the size limit',
      );
    }
  }

  private async propfind(
    url: string,
    depth: '0' | '1',
    body: string,
  ): Promise<DavNode[]> {
    const requestUrl = this.resolveScopedHref(url, this.scopeBase.toString());
    const credentialHeaders = await this.credentialProvider.getRequestHeaders();
    const headers = new Headers(credentialHeaders);
    headers.set('Content-Type', 'application/xml; charset=utf-8');
    headers.set('Depth', depth);

    const response = await this.sendRequest(requestUrl, {
      method: 'PROPFIND',
      headers,
      body,
      redirect: 'manual',
    });

    if (!response.ok) {
      throw new CalDavDiscoveryError(
        `CalDAV PROPFIND failed with status ${response.status}`,
        response.status,
        requestUrl,
      );
    }

    const xml = await this.readXml(response);
    const document = asNode(parser.parse(xml));
    const multistatus = asNode(document?.multistatus);
    return asArray(multistatus?.response).flatMap((value) => {
      const node = asNode(value);
      return node ? [node] : [];
    });
  }
}

function parseConfiguredBaseUrl(baseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new CalDavDiscoveryError('CalDAV base URL is invalid');
  }

  if (
    !/^https?:\/\//i.test(baseUrl) ||
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    hasUrlCredentials(parsed)
  ) {
    throw new CalDavDiscoveryError('CalDAV base URL is invalid');
  }

  assertSafeRawHref(baseUrl);
  if (!parsed.pathname.endsWith('/')) {
    parsed.pathname = `${parsed.pathname}/`;
  }
  return parsed;
}

function assertSafeRawHref(href: string): void {
  if (
    href.length === 0 ||
    href !== href.trim() ||
    containsAsciiControlOrSpace(href) ||
    href.includes('\\') ||
    href.includes('?') ||
    href.includes('#')
  ) {
    throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
  }

  const scheme = /^[a-z][a-z\d+.-]*:/i.test(href);
  if (scheme && !/^https?:\/\//i.test(href)) {
    throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
  }

  const authorityMatch = href.match(/^(?:https?:)?\/\/([^/?#]*)/i);
  const authority = authorityMatch?.[1];
  if (authorityMatch && !authority) {
    throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
  }
  if (authority?.includes('@')) {
    throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
  }

  const path = authorityMatch ? href.slice(authorityMatch[0].length) : href;
  for (const segment of path.split('/')) {
    assertSafePathSegment(segment);
  }
}

function assertSafePathSegment(segment: string): void {
  if (/%(?![\da-f]{2})/i.test(segment)) {
    throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
  }

  let current = segment;
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      current === '..' ||
      current.includes('/') ||
      current.includes('\\') ||
      containsAsciiControlOrSpace(current)
    ) {
      throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
    }

    if (!/%[\da-f]{2}/i.test(current)) {
      return;
    }

    try {
      current = decodeURIComponent(current);
    } catch {
      throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
    }
  }

  throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
}

function isPathWithinScope(pathname: string, scopePathname: string): boolean {
  const requestSegments = decodedPathSegments(pathname);
  const scopeSegments = decodedPathSegments(scopePathname);
  return (
    requestSegments.length >= scopeSegments.length &&
    scopeSegments.every((segment, index) => requestSegments[index] === segment)
  );
}

function decodedPathSegments(pathname: string): string[] {
  const segments = pathname.split('/').slice(1);
  if (segments[segments.length - 1] === '') {
    segments.pop();
  }
  return segments.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      throw new CalDavDiscoveryError(UNSAFE_DISCOVERY_URL_ERROR);
    }
  });
}

function hasUrlCredentials(url: URL): boolean {
  return url.username.length > 0 || url.password.length > 0;
}

function containsAsciiControlOrSpace(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function successfulProperties(response: DavNode): DavNode {
  const result: DavNode = {};

  for (const propstatValue of asArray(response.propstat)) {
    const propstat = asNode(propstatValue);
    const status = textValue(propstat?.status);
    if (!status?.includes(' 200 ')) {
      continue;
    }

    Object.assign(result, asNode(propstat?.prop) ?? {});
  }

  return result;
}

function isCalendarCollection(resourceType: unknown): boolean {
  const node = asNode(resourceType);
  return Boolean(
    node && Object.prototype.hasOwnProperty.call(node, 'calendar'),
  );
}

function componentNames(componentSet: unknown): string[] {
  const node = asNode(componentSet);
  return asArray(node?.comp).flatMap((component) => {
    const name = textValue(asNode(component)?.['@_name']);
    return name ? [name.toUpperCase()] : [];
  });
}

function readOnlyValue(privilegeSet: unknown): boolean | undefined {
  const node = asNode(privilegeSet);
  if (!node) {
    return undefined;
  }

  const privilegeNames = asArray(node.privilege).flatMap((privilege) =>
    Object.keys(asNode(privilege) ?? {}),
  );

  return !privilegeNames.some(
    (privilege) =>
      privilege === 'all' ||
      privilege === 'write' ||
      privilege === 'write-content',
  );
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function asNode(value: unknown): DavNode | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as DavNode)
    : undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}

function preservedTextValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function propPatchPropertyStatus(
  xml: string,
  propertyName: string,
): number | undefined {
  const document = namespaceAwareParser.parse(xml);
  const targetNamespace =
    propertyName === 'displayname'
      ? 'DAV:'
      : propertyName === 'calendar-description'
        ? 'urn:ietf:params:xml:ns:caldav'
        : 'http://apple.com/ns/ical/';
  return findPropertyStatus(document, {}, targetNamespace, propertyName);
}

function findPropertyStatus(
  value: unknown,
  inheritedNamespaces: Record<string, string>,
  targetNamespace: string,
  targetLocalName: string,
): number | undefined {
  const node = asNode(value);
  if (!node) return undefined;

  const namespaces = { ...inheritedNamespaces };
  for (const [name, attribute] of Object.entries(node)) {
    if (name === '@_xmlns' && typeof attribute === 'string') {
      namespaces[''] = attribute;
    } else if (name.startsWith('@_xmlns:') && typeof attribute === 'string') {
      namespaces[name.slice('@_xmlns:'.length)] = attribute;
    }
  }

  for (const [qualifiedName, childValue] of Object.entries(node)) {
    if (qualifiedName.startsWith('@_') || qualifiedName === '#text') continue;
    for (const child of asArray(childValue)) {
      const childNode = asNode(child);
      const childNamespaces = namespaceDeclarations(childNode, namespaces);
      const resolved = resolveQName(qualifiedName, childNamespaces);
      if (resolved?.namespace === 'DAV:' && resolved.localName === 'propstat') {
        const property = directElement(
          childNode,
          childNamespaces,
          'DAV:',
          'prop',
        );
        if (property?.node) {
          const matchesProperty = Object.entries(property.node).some(
            ([name, propertyValue]) => {
              if (name.startsWith('@_') || name === '#text') return false;
              return asArray(propertyValue).some((item) => {
                const itemNamespaces = namespaceDeclarations(
                  asNode(item),
                  property.namespaces,
                );
                const itemName = resolveQName(name, itemNamespaces);
                return (
                  itemName?.namespace === targetNamespace &&
                  itemName.localName === targetLocalName
                );
              });
            },
          );
          if (matchesProperty) {
            const statusElement = directElement(
              childNode,
              childNamespaces,
              'DAV:',
              'status',
            );
            const statusNode = statusElement && asNode(statusElement.value);
            const status = textValue(
              statusNode?.['#text'] ?? statusElement?.value,
            );
            const match = status?.match(/\s(\d{3})\s/);
            if (match) return Number(match[1]);
          }
        }
      }

      const nested = findPropertyStatus(
        child,
        childNamespaces,
        targetNamespace,
        targetLocalName,
      );
      if (nested !== undefined) return nested;
    }
  }

  return undefined;
}

function namespaceDeclarations(
  node: DavNode | undefined,
  inherited: Record<string, string>,
): Record<string, string> {
  const namespaces = { ...inherited };
  for (const [name, value] of Object.entries(node ?? {})) {
    if (name === '@_xmlns' && typeof value === 'string') {
      namespaces[''] = value;
    } else if (name.startsWith('@_xmlns:') && typeof value === 'string') {
      namespaces[name.slice('@_xmlns:'.length)] = value;
    }
  }
  return namespaces;
}

function resolveQName(
  qualifiedName: string,
  namespaces: Record<string, string>,
): { namespace?: string; localName: string } | undefined {
  const separator = qualifiedName.indexOf(':');
  if (separator < 0) {
    return { namespace: namespaces[''], localName: qualifiedName };
  }
  const prefix = qualifiedName.slice(0, separator);
  const namespace = namespaces[prefix];
  return namespace
    ? { namespace, localName: qualifiedName.slice(separator + 1) }
    : undefined;
}

function directElement(
  node: DavNode | undefined,
  namespaces: Record<string, string>,
  targetNamespace: string,
  targetLocalName: string,
):
  | {
      value: unknown;
      node: DavNode | undefined;
      namespaces: Record<string, string>;
    }
  | undefined {
  if (!node) return undefined;
  for (const [name, value] of Object.entries(node)) {
    if (name.startsWith('@_') || name === '#text') continue;
    for (const child of asArray(value)) {
      const childNamespaces = namespaceDeclarations(asNode(child), namespaces);
      const resolved = resolveQName(name, childNamespaces);
      if (
        resolved?.namespace === targetNamespace &&
        resolved.localName === targetLocalName
      ) {
        return {
          value: child,
          node: asNode(child),
          namespaces: childNamespaces,
        };
      }
    }
  }
  return undefined;
}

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

import { NextFunction, raw, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { AppserviceCryptoRuntime } from './AppserviceCryptoRuntime';

/** Ingress is mounted before general request logging and body parsing. */
export class AppserviceCryptoGateway {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private sequence = 0;
  private readonly parser = raw({ type: 'application/json', limit: '2mb' });
  constructor(
    private readonly token: string,
    private readonly releaseToken: string,
    private readonly runtime: AppserviceCryptoRuntime,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (req.path.startsWith('/_matrix/app/v1/crypto')) {
      if (
        req.path !== '/_matrix/app/v1/crypto/release' ||
        req.method !== 'POST' ||
        req.url.includes('?')
      ) {
        res.status(404).end();
        return;
      }
      if (!authorized(req, this.releaseToken)) {
        res.status(401).end();
        return;
      }
      if (
        (req.headers['content-length'] &&
          req.headers['content-length'] !== '0') ||
        req.headers['transfer-encoding']
      ) {
        res.status(400).end();
        return;
      }
      void this.release(res);
      return;
    }
    if (!req.path.startsWith('/_matrix/app/v1/transactions')) {
      next();
      return;
    }
    const match =
      /^\/_matrix\/app\/v1\/transactions\/([A-Za-z0-9._~-]{1,255})$/u.exec(
        req.path,
      );
    if (!match || req.method !== 'PUT' || req.url.includes('?')) {
      res.status(404).end();
      return;
    }
    if (!authorized(req, this.token)) {
      res.status(401).end();
      return;
    }
    const id = match[1];
    const sequence = ++this.sequence;
    if (this.pending >= 32 || !this.runtime.canAdmitIngress(id)) {
      this.runtime.rejectIngress(id, sequence);
      res
        .status(503)
        .json({ errcode: 'M_UNKNOWN', error: 'Transaction unavailable' });
      return;
    }
    this.pending++;
    this.runtime.beginIngress();
    const body = new Promise<{ valid: boolean; value?: unknown }>((resolve) => {
      this.parser(req, res, (error: unknown) => {
        if (error || !Buffer.isBuffer(req.body)) {
          resolve({ valid: false });
          return;
        }
        try {
          resolve({
            valid: true,
            value: JSON.parse(req.body.toString('utf8')),
          });
        } catch {
          resolve({ valid: false });
        }
      });
    });
    const job = this.tail.then(async () => {
      const parsed = await body;
      if (!this.runtime.canProcessIngress(id, sequence)) {
        this.runtime.rejectIngress(id, sequence);
        res
          .status(503)
          .json({ errcode: 'M_UNKNOWN', error: 'Transaction unavailable' });
        return;
      }
      return parsed.valid
        ? this.process(id, sequence, parsed.value, res)
        : this.rejectMalformed(id, sequence, res);
    });
    this.tail = job.then(
      () => undefined,
      () => undefined,
    );
    void job.then(
      () => {
        this.pending--;
        this.runtime.endIngress();
        return undefined;
      },
      () => {
        this.pending--;
        this.runtime.endIngress();
        return undefined;
      },
    );
  }

  private async release(res: Response): Promise<void> {
    try {
      if (await this.runtime.releaseAfterCatchup()) res.status(204).end();
      else res.status(409).end();
    } catch {
      res.status(503).end();
    }
  }

  private async rejectMalformed(
    id: string,
    sequence: number,
    res: Response,
  ): Promise<void> {
    this.runtime.rejectIngress(id, sequence);
    try {
      const { transactions } = await this.runtime.start();
      await transactions.process(id, undefined);
    } catch {
      // The processor retains this transaction as pending until it is retried.
    }
    res
      .status(503)
      .json({ errcode: 'M_UNKNOWN', error: 'Transaction unavailable' });
  }

  private async process(
    id: string,
    sequence: number,
    body: unknown,
    res: Response,
  ): Promise<void> {
    try {
      const { transactions } = await this.runtime.start();
      await transactions.process(id, body);
      this.runtime.confirmIngress(id);
      res.status(200).json({});
    } catch {
      this.runtime.rejectIngress(id, sequence);
      res
        .status(503)
        .json({ errcode: 'M_UNKNOWN', error: 'Transaction unavailable' });
    }
  }
}

function authorized(req: Request, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(
    typeof req.headers.authorization === 'string'
      ? req.headers.authorization
      : '',
  );
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

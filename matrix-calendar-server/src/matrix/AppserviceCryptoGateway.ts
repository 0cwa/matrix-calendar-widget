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
  private readonly parser = raw({ type: 'application/json', limit: '2mb' });
  constructor(
    private readonly token: string,
    private readonly runtime: AppserviceCryptoRuntime,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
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
    const provided = req.headers.authorization;
    const expected = Buffer.from(`Bearer ${this.token}`);
    const actual = Buffer.from(typeof provided === 'string' ? provided : '');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      res.status(401).end();
      return;
    }
    this.parser(req, res, (error: unknown) => {
      if (error || !Buffer.isBuffer(req.body)) {
        void this.rejectMalformed(match[1], res);
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(req.body.toString('utf8'));
      } catch {
        void this.rejectMalformed(match[1], res);
        return;
      }
      void this.process(match[1], body, res);
    });
  }
  private async rejectMalformed(id: string, res: Response): Promise<void> {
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
    body: unknown,
    res: Response,
  ): Promise<void> {
    try {
      const { transactions } = await this.runtime.start();
      await transactions.process(id, body);
      res.status(200).json({});
    } catch {
      res
        .status(503)
        .json({ errcode: 'M_UNKNOWN', error: 'Transaction unavailable' });
    }
  }
}

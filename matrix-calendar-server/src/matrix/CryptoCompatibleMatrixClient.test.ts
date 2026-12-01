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

import { MatrixClient } from 'matrix-bot-sdk';
import { CryptoCompatibleMatrixClient } from './CryptoCompatibleMatrixClient';

describe('CryptoCompatibleMatrixClient', () => {
  it('omits only null device keys on crypto key uploads', async () => {
    const request = jest
      .spyOn(MatrixClient.prototype, 'doRequest')
      .mockResolvedValue({});
    try {
      const client = new CryptoCompatibleMatrixClient(
        'https://matrix.example.test',
        'token',
      );
      const body = { device_keys: null, one_time_keys: { key: 'value' } };
      await client.doRequest(
        'POST',
        '/_matrix/client/v3/keys/upload',
        null,
        body,
      );
      expect(request).toHaveBeenLastCalledWith(
        'POST',
        '/_matrix/client/v3/keys/upload',
        null,
        { one_time_keys: { key: 'value' } },
      );
      expect(body.device_keys).toBeNull();
      await client.doRequest(
        'POST',
        '/_matrix/client/v3/keys/query',
        null,
        body,
      );
      expect(request).toHaveBeenLastCalledWith(
        'POST',
        '/_matrix/client/v3/keys/query',
        null,
        body,
      );
      const populated = { device_keys: { user_id: '@bot:example.test' } };
      await client.doRequest(
        'POST',
        '/_matrix/client/v3/keys/upload',
        null,
        populated,
      );
      expect(request).toHaveBeenLastCalledWith(
        'POST',
        '/_matrix/client/v3/keys/upload',
        null,
        populated,
      );
    } finally {
      request.mockRestore();
    }
  });
});

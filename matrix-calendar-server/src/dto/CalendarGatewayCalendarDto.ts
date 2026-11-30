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

import { Calendar } from '@matrix-calendar-widget/calendar';

export class CalendarGatewayCalendarDto implements Calendar {
  constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly color?: string,
    public readonly readOnly?: boolean,
    public readonly description?: string,
    public readonly supportedComponents?: string[],
    public readonly operatorManaged?: boolean,
    public readonly canManagePublicFeed?: boolean,
    public readonly canManagePrivateClients?: boolean,
  ) {}
}

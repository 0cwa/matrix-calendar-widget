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

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { MatrixOpenIdCredentialParam } from '../decorator/MatrixOpenIdCredentialParam';
import { UserContextParam } from '../decorator/UserContextParam';
import { MatrixAuthGuard } from '../guard/MatrixAuthGuard';
import { IMatrixOpenIdCredential } from '../model/IMatrixOpenIdCredential';
import { IUserContext } from '../model/IUserContext';
import { PrivateCalendarAccountService } from '../service/private-client/PrivateCalendarAccountService';

/** Read-only multi-calendar CalDAV accounts (ADR049). */
@Controller({ path: 'calendar/private-accounts', version: ['1'] })
@UseGuards(MatrixAuthGuard)
export class PrivateCalendarAccountController {
  constructor(private readonly accounts: PrivateCalendarAccountService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  overview(
    @UserContextParam() userContext: IUserContext,
    @MatrixOpenIdCredentialParam()
    openIdCredential: IMatrixOpenIdCredential | undefined,
    @Query('roomId') roomId: string | undefined,
  ) {
    return this.accounts.overview(userContext, openIdCredential, roomId);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  create(
    @UserContextParam() userContext: IUserContext,
    @MatrixOpenIdCredentialParam()
    openIdCredential: IMatrixOpenIdCredential | undefined,
    @Body() body: unknown,
  ) {
    return this.accounts.create(
      userContext,
      openIdCredential,
      parseOptionalRoomId(body),
    );
  }

  @Put('room-subscriptions')
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  setRoomSubscriptions(
    @UserContextParam() userContext: IUserContext,
    @Body() body: unknown,
  ) {
    if (
      !isPlainObject(body) ||
      Object.keys(body).some((key) => !['roomId', 'enabled'].includes(key))
    ) {
      throw invalidBody();
    }
    return this.accounts.setRoomSubscriptionPolicy(
      userContext,
      body.roomId,
      body.enabled,
    );
  }

  @Post(':appId/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  refresh(
    @UserContextParam() userContext: IUserContext,
    @MatrixOpenIdCredentialParam()
    openIdCredential: IMatrixOpenIdCredential | undefined,
    @Param('appId') appId: string,
    @Body() body: unknown,
  ) {
    return this.accounts.refresh(
      userContext,
      openIdCredential,
      appId,
      parseOptionalRoomId(body),
    );
  }

  @Delete(':appId')
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  revoke(
    @UserContextParam() userContext: IUserContext,
    @MatrixOpenIdCredentialParam()
    openIdCredential: IMatrixOpenIdCredential | undefined,
    @Param('appId') appId: string,
  ) {
    return this.accounts.revoke(userContext, openIdCredential, appId);
  }
}

function parseOptionalRoomId(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (
    !isPlainObject(body) ||
    Object.keys(body).some((key) => key !== 'roomId') ||
    (body.roomId !== undefined && typeof body.roomId !== 'string')
  ) {
    throw invalidBody();
  }
  return body.roomId as string | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidBody(): BadRequestException {
  return new BadRequestException({
    code: 'private-calendar-account-request-invalid',
    message: 'Calendar app account request is invalid',
  });
}

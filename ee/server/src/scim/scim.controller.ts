import {
  type CallHandler, Body, Controller, Delete, type ExecutionContext, Get, HttpCode, Injectable, type NestInterceptor, Param, Patch, Post, Put, Query, Req, Res,
  UseFilters, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '@sheeptrack/server/auth/decorators.js';
import { schemas, resourceTypes, serviceProviderConfig } from './scim-discovery.js';
import { ScimErrorFilter } from './scim-error.filter.js';
import { SCIM_CONTENT_TYPE, ScimError, listResponse, type HttpResponse as Response } from './scim-protocol.js';
import { ScimGuard, type ScimRequest } from './scim.guard.js';
import { ScimService, scimActor, type ListQuery } from './scim.service.js';

/** Every answer of these routes is `application/scim+json` (RFC 7644 §3.1). */
@Injectable()
class ScimContentType implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): ReturnType<CallHandler['handle']> {
    ctx.switchToHttp().getResponse<Response>().setHeader('Content-Type', SCIM_CONTENT_TYPE);
    return next.handle();
  }
}

const actor = (req: ScimRequest) => scimActor(req.scimToken!.id);

/**
 * SCIM 2.0 service provider of one organization (module `scim`): base URL `<PUBLIC_URL>/scim/v2/<orgId>`, bearer token from the dashboard.
 * Outside the dashboard's authentication on purpose (@Public: no cookie, no CSRF, no API key); ScimGuard authenticates instead. Not part of
 * the public REST API description: identity providers speak SCIM, not OpenAPI.
 */
@ApiExcludeController()
@Public()
@UseGuards(ScimGuard)
@UseFilters(ScimErrorFilter)
@UseInterceptors(ScimContentType)
@Controller('scim/v2/:orgId')
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  // ---- discovery ----
  @Get('ServiceProviderConfig')
  spc(@Param('orgId') orgId: string) { return serviceProviderConfig(ScimService.baseUrl(orgId)); }

  @Get('ResourceTypes')
  resourceTypes(@Param('orgId') orgId: string) { const all = resourceTypes(ScimService.baseUrl(orgId)); return listResponse(all, all.length, 1); }

  @Get('ResourceTypes/:id')
  resourceType(@Param('orgId') orgId: string, @Param('id') id: string) {
    const r = resourceTypes(ScimService.baseUrl(orgId)).find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!r) throw new ScimError(404, `Resource type ${id} not found`);
    return r;
  }

  @Get('Schemas')
  schemas(@Param('orgId') orgId: string) { const all = schemas(ScimService.baseUrl(orgId)); return listResponse(all, all.length, 1); }

  @Get('Schemas/:id')
  schema(@Param('orgId') orgId: string, @Param('id') id: string) {
    const s = schemas(ScimService.baseUrl(orgId)).find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!s) throw new ScimError(404, `Schema ${id} not found`);
    return s;
  }

  // ---- users ----
  @Get('Users')
  listUsers(@Param('orgId') orgId: string, @Query() q: ListQuery) { return this.scim.listUsers(orgId, q); }

  @Get('Users/:id')
  getUser(@Param('orgId') orgId: string, @Param('id') id: string, @Query() q: ListQuery) { return this.scim.getUser(orgId, id, q); }

  @Post('Users')
  async createUser(@Param('orgId') orgId: string, @Req() req: ScimRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const u = await this.scim.createUser(orgId, actor(req), body);
    res.setHeader('Location', (u.meta as { location: string }).location);
    return u;
  }

  @Put('Users/:id')
  replaceUser(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest, @Body() body: unknown) { return this.scim.replaceUser(orgId, actor(req), id, body); }

  @Patch('Users/:id')
  patchUser(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest, @Body() body: unknown) { return this.scim.patchUser(orgId, actor(req), id, body); }

  @Delete('Users/:id')
  @HttpCode(204)
  async deleteUser(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest) { await this.scim.deleteUser(orgId, actor(req), id); }

  // ---- groups ----
  @Get('Groups')
  listGroups(@Param('orgId') orgId: string, @Query() q: ListQuery) { return this.scim.listGroups(orgId, q); }

  @Get('Groups/:id')
  getGroup(@Param('orgId') orgId: string, @Param('id') id: string, @Query() q: ListQuery) { return this.scim.getGroup(orgId, id, q); }

  @Post('Groups')
  async createGroup(@Param('orgId') orgId: string, @Req() req: ScimRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const g = await this.scim.createGroup(orgId, actor(req), body);
    res.setHeader('Location', (g.meta as { location: string }).location);
    return g;
  }

  @Put('Groups/:id')
  replaceGroup(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest, @Body() body: unknown) { return this.scim.replaceGroup(orgId, actor(req), id, body); }

  /** 204, as Entra asks (returning every member of a large group on each change is costly); Okta accepts it too. */
  @Patch('Groups/:id')
  @HttpCode(204)
  async patchGroup(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest, @Body() body: unknown) { await this.scim.patchGroup(orgId, actor(req), id, body); }

  @Delete('Groups/:id')
  @HttpCode(204)
  async deleteGroup(@Param('orgId') orgId: string, @Param('id') id: string, @Req() req: ScimRequest) { await this.scim.deleteGroup(orgId, actor(req), id); }
}

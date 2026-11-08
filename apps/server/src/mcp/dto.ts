import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional } from 'class-validator';
import { TOOL_NAMES } from './tools.js';

export class UpdateMcpSettingsDto {
  @ApiPropertyOptional({ description: 'Serve /mcp for this project' }) @IsOptional() @IsBoolean() mcpEnabled?: boolean;
  @ApiPropertyOptional({ enum: TOOL_NAMES, isArray: true, description: 'Tools agents may list and call' })
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsIn(TOOL_NAMES, { each: true }) mcpTools?: string[];
  @ApiPropertyOptional({ description: 'Allow write tools (the key also needs the write scope)' }) @IsOptional() @IsBoolean() mcpWrite?: boolean;
}

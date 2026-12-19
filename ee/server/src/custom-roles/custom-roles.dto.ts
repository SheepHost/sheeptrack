import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength, ValidateIf } from 'class-validator';
import { CAPABILITIES, CUSTOM_ROLE_BASES } from '@sheeptrack/server/auth/capabilities.js';

export class CreateCustomRoleDto {
  @ApiProperty({ example: 'Support' }) @IsString() @Length(1, 60) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiProperty({ enum: CUSTOM_ROLE_BASES }) @IsIn(CUSTOM_ROLE_BASES) baseRole: (typeof CUSTOM_ROLE_BASES)[number];
  @ApiProperty({ enum: CAPABILITIES, isArray: true, description: 'Capabilities taken away from the base role' })
  @IsArray() @ArrayUnique() @ArrayMaxSize(CAPABILITIES.length) @IsIn(CAPABILITIES, { each: true }) removed: string[];
}

export class UpdateCustomRoleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiPropertyOptional({ enum: CUSTOM_ROLE_BASES }) @IsOptional() @IsIn(CUSTOM_ROLE_BASES) baseRole?: (typeof CUSTOM_ROLE_BASES)[number];
  @ApiPropertyOptional({ enum: CAPABILITIES, isArray: true })
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(CAPABILITIES.length) @IsIn(CAPABILITIES, { each: true }) removed?: string[];
}

export class DeleteCustomRoleQuery {
  @ApiPropertyOptional({ description: 'Required while the role is assigned: a built-in role (viewer, member, admin) or the id of another custom role' })
  @IsOptional() @IsString() @MaxLength(40) replaceWith?: string;
}

export class AssignCustomRoleDto {
  @ApiProperty({ nullable: true, description: 'null takes the custom role away: the member keeps its base role as a built-in role' })
  @ValidateIf((_, v) => v !== null) @IsUUID() customRoleId: string | null;
}

export class AssignProjectCustomRoleDto {
  @ApiProperty() @IsUUID() customRoleId: string;
}

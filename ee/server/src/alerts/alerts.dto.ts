import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { CHANNELS, CONDITIONS, EVENT_NAME_MAX, MAX_EMAIL_RECIPIENTS, METRICS, URL_TEXT_MAX, WINDOWS, type AlertWindow, type Channel, type Condition, type Metric } from './alerts.logic.js';

/** No control characters: the name goes into an e-mail subject. */
const NAME_RE = /^[^\u0000-\u001f\u007f]+$/;

/** What is measured and when it counts as a breach: shared by the rule itself and by the live preview. */
export class AlertDefinitionDto {
  @ApiProperty({ enum: METRICS }) @IsIn(METRICS) metric: Metric;
  @ApiPropertyOptional({ description: 'event_count: the event to count' }) @IsOptional() @IsString() @Length(1, EVENT_NAME_MAX) eventName?: string | null;
  @ApiPropertyOptional({ description: 'pageviews: only URLs that contain this text (empty = every page)' }) @IsOptional() @IsString() @MaxLength(URL_TEXT_MAX) urlContains?: string | null;
  @ApiPropertyOptional({ enum: ['prod', 'dev'], description: 'Empty = both environments' }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string | null;
  @ApiPropertyOptional({ description: 'funnel_conversion: copy of a funnel ({ steps, windowSeconds?, order? }, same shape as POST /analytics/funnel)', type: 'object', additionalProperties: true }) @IsOptional() @IsObject() funnel?: Record<string, unknown> | null;
  @ApiProperty({ enum: CONDITIONS }) @IsIn(CONDITIONS) condition: Condition;
  @ApiProperty({ description: 'above / below: a value (a percentage for a funnel); drop_pct / rise_pct: the change in percent compared with the previous window' }) @IsNumber({ allowNaN: false, allowInfinity: false }) threshold: number;
  @ApiProperty({ enum: WINDOWS, description: 'The period the value is measured over: the last hour or the last 24 hours (compared with the one before it)' }) @IsIn(WINDOWS) window: AlertWindow;
}

export class CreateAlertDto extends AlertDefinitionDto {
  @ApiProperty() @IsString() @Length(1, 100) @Matches(NAME_RE) name: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Members of the organization who get the e-mail' }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_EMAIL_RECIPIENTS) @IsUUID('all', { each: true }) emailUserIds?: string[];
  @ApiPropertyOptional({ description: 'Slack incoming webhook URL (public https address); stored encrypted, never returned' }) @IsOptional() @IsString() @MaxLength(500) slackUrl?: string;
  @ApiPropertyOptional({ description: 'Address that receives a signed JSON POST (public https address); stored encrypted, never returned' }) @IsOptional() @IsString() @MaxLength(500) webhookUrl?: string;
}

/** Every field optional: what is left out keeps its value. `slackUrl` / `webhookUrl` set to an empty string or null remove that channel. */
export class UpdateAlertDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) @Matches(NAME_RE) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ enum: METRICS }) @IsOptional() @IsIn(METRICS) metric?: Metric;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, EVENT_NAME_MAX) eventName?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(URL_TEXT_MAX) urlContains?: string | null;
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() funnel?: Record<string, unknown> | null;
  @ApiPropertyOptional({ enum: CONDITIONS }) @IsOptional() @IsIn(CONDITIONS) condition?: Condition;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) threshold?: number;
  @ApiPropertyOptional({ enum: WINDOWS }) @IsOptional() @IsIn(WINDOWS) window?: AlertWindow;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_EMAIL_RECIPIENTS) @IsUUID('all', { each: true }) emailUserIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) slackUrl?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) webhookUrl?: string | null;
}

export class TestAlertDto {
  @ApiProperty({ enum: CHANNELS }) @IsIn(CHANNELS) channel: Channel;
  @ApiPropertyOptional({ description: 'Rule the test is for; what the body gives (addresses, recipients) is tried in place of what is stored' }) @IsOptional() @IsUUID() alertId?: string;
  @ApiPropertyOptional({ description: 'Name shown in the test message when no rule is given' }) @IsOptional() @IsString() @Length(1, 100) @Matches(NAME_RE) name?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_EMAIL_RECIPIENTS) @IsUUID('all', { each: true }) emailUserIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) slackUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) webhookUrl?: string;
}

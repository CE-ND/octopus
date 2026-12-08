import type { LLMChannel } from '@/api/endpoints/model';
import type { SiteModelRouteType } from '@/api/endpoints/site-channel';
import { GroupMode } from '@/api/endpoints/group';
import { SITE_ROUTE_COLUMN_ORDER } from '@/components/modules/site-channel/constants';

export const MODE_LABELS: Record<GroupMode, string> = {
    [GroupMode.RoundRobin]: 'roundRobin',
    [GroupMode.Random]: 'random',
    [GroupMode.Failover]: 'failover',
    [GroupMode.Weighted]: 'weighted',
} as const;

export function normalizeKey(value: string) {
    return value.trim().toLowerCase();
}

export function modelChannelKey(channelId: number, modelName: string) {
    return `${channelId}-${modelName}`;
}

export function memberKey(member: Pick<LLMChannel, 'channel_id' | 'name'>) {
    return modelChannelKey(member.channel_id, member.name);
}

export function matchesGroupName(modelName: string, groupKey: string) {
    if (!groupKey) return false;
    return modelName.toLowerCase().includes(groupKey);
}

export function buildChannelNameByModelKey(modelChannels: LLMChannel[]) {
    const map = new Map<string, string>();
    modelChannels.forEach((mc) => {
        map.set(modelChannelKey(mc.channel_id, mc.name), mc.channel_name);
    });
    return map;
}

/**
 * 站点渠道的 site_group_key 在启用协议拆分后会带 `::<route>` 后缀，
 * 但站点模型路由接口只接受基础分组名。
 */
export function baseSiteGroupKey(value: string | null | undefined) {
    const raw = (value ?? '').trim();
    const separator = raw.indexOf('::');
    return separator >= 0 ? raw.slice(0, separator) : raw;
}

/** LLMChannel.endpoint_type 后端已输出为 SiteModelRouteType 字面量。 */
export function siteRouteTypeFromEndpoint(value: string | null | undefined): SiteModelRouteType {
    const raw = (value ?? '').trim();
    return (SITE_ROUTE_COLUMN_ORDER as string[]).includes(raw)
        ? raw as SiteModelRouteType
        : 'unknown';
}



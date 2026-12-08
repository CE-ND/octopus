'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, HelpCircle, Loader2, MoreHorizontal, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AnimatePresence, motion } from 'motion/react';
import { useCopyToClipboard } from '@uidotdev/usehooks';
import { useModelChannelList, type LLMChannel } from '@/api/endpoints/model';
import { useUpdateAnySiteChannelModelRoute, type SiteModelRouteType } from '@/api/endpoints/site-channel';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/common/Toast';
import { cn } from '@/lib/utils';
import { getModelIcon } from '@/lib/model-icons';
import type { GroupMode } from '@/api/endpoints/group';
import type { SelectedMember } from './ItemList';
import { MemberList } from './ItemList';
import {
    baseSiteGroupKey,
    matchesGroupName,
    memberKey,
    normalizeKey,
    siteRouteTypeFromEndpoint,
    MODE_LABELS,
} from './utils';
import { SITE_ROUTE_COLUMN_ORDER } from '@/components/modules/site-channel/constants';
import { routeTypeLabel } from '@/components/modules/site-channel/utils';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/animate-ui/components/animate/tooltip';

export type GroupEditorValues = {
    name: string;
    match_regex: string;
    mode: GroupMode;
    first_token_time_out: number;
    session_keep_time: number;
    retry_enabled: boolean;
    max_retries: number;
    members: SelectedMember[];
};

const MANUAL_SITE_KEY = '__manual__';

type PickerChannelNode = {
    key: string;
    label: string; // 分组名-协议（default-Anthropic），手动渠道用 channel_name
    models: LLMChannel[];
};

type PickerAccountNode = {
    key: string;
    label: string;
    channels: PickerChannelNode[];
    modelCount: number;
};

type PickerSiteNode = {
    key: string;
    label: string;
    accounts: PickerAccountNode[];
    modelCount: number;
};

/** 按 站点 → 账号 → 协议渠道 三级分桶；无站点归属的手动渠道归入兜底桶。 */
function buildSiteTree(modelChannels: LLMChannel[]): PickerSiteNode[] {
    const siteBuckets = new Map<string, PickerSiteNode>();
    const manualModels: LLMChannel[] = [];

    const siteKeyOf = (mc: LLMChannel) =>
        mc.site_id != null ? `site:${mc.site_id}` : `site:${(mc.site_name || '').trim() || 'unknown'}`;
    // 账号按「站点内名称」合并：同一站点下常存在多个同名账号（重复导入/同步
    // 产生，id 不同但实际是同一用户），展示层面合并为一个节点，渠道仍按
    // channel_id 区分。
    const accountKeyOf = (mc: LLMChannel) => {
        const name = (mc.site_account_name || '').trim();
        return name ? `acc:${name}` : 'acc:default';
    };
    const channelKeyOf = (mc: LLMChannel) => `ch:${mc.channel_id}`;

    for (const mc of modelChannels) {
        if (mc.site_id == null && !(mc.site_name || '').trim()) {
            manualModels.push(mc);
            continue;
        }
        const sKey = siteKeyOf(mc);
        let site = siteBuckets.get(sKey);
        if (!site) {
            site = { key: sKey, label: (mc.site_name || '').trim() || '未知站点', accounts: [], modelCount: 0 };
            siteBuckets.set(sKey, site);
        }
        const aKey = accountKeyOf(mc);
        // find 的键必须与创建时的复合键一致，否则每行都会新建节点。
        let account = site.accounts.find((a) => a.key === `${sKey}/${aKey}`);
        if (!account) {
            account = { key: `${sKey}/${aKey}`, label: (mc.site_account_name || '').trim() || '默认账号', channels: [], modelCount: 0 };
            site.accounts.push(account);
        }
        const cKey = channelKeyOf(mc);
        let channel = account.channels.find((c) => c.key === `${aKey}/${cKey}`);
        if (!channel) {
            channel = {
                key: `${aKey}/${cKey}`,
                label: [mc.site_group_name, mc.endpoint_type].map((v) => v?.trim?.() ?? '').filter(Boolean).join('-') || mc.channel_name,
                models: [],
            };
            account.channels.push(channel);
        }
        channel.models.push(mc);
    }

    const sortByLabel = <T extends { label: string }>(items: T[]) =>
        [...items].sort((a, b) => a.label.localeCompare(b.label));

    const sites = Array.from(siteBuckets.values()).map((site) => ({
        ...site,
        accounts: sortByLabel(site.accounts).map((account) => ({
            ...account,
            channels: sortByLabel(account.channels).map((channel) => ({
                ...channel,
                models: [...channel.models].sort((a, b) => a.name.localeCompare(b.name)),
            })),
            modelCount: account.channels.reduce((acc, c) => acc + c.models.length, 0),
        })),
        modelCount: 0,
    }));
    for (const site of sites) {
        site.modelCount = site.accounts.reduce((acc, a) => acc + a.modelCount, 0);
    }

    if (manualModels.length > 0) {
        const byChannel = new Map<number, PickerChannelNode>();
        for (const mc of manualModels) {
            const cKey = channelKeyOf(mc);
            let channel = byChannel.get(mc.channel_id);
            if (!channel) {
                channel = { key: `${MANUAL_SITE_KEY}/${cKey}`, label: mc.channel_name, models: [] };
                byChannel.set(mc.channel_id, channel);
            }
            channel.models.push(mc);
        }
        const channels = sortByLabel(Array.from(byChannel.values())).map((channel) => ({
            ...channel,
            models: [...channel.models].sort((a, b) => a.name.localeCompare(b.name)),
        }));
        sites.push({
            key: MANUAL_SITE_KEY,
            label: '手动渠道',
            accounts: [{
                key: `${MANUAL_SITE_KEY}/acc`,
                label: '手动渠道',
                channels,
                modelCount: manualModels.length,
            }],
            modelCount: manualModels.length,
        });
    }
    return sites;
}

/** 站点名/账号名/渠道名/模型名任一命中即保留对应层级。 */
function filterSiteTree(sites: PickerSiteNode[], normalizedSearch: string): PickerSiteNode[] {
    if (!normalizedSearch) return sites;
    const result: PickerSiteNode[] = [];
    for (const site of sites) {
        const siteMatch = site.label.toLowerCase().includes(normalizedSearch);
        const accounts: PickerAccountNode[] = [];
        for (const account of site.accounts) {
            const accountMatch = account.label.toLowerCase().includes(normalizedSearch);
            const channels: PickerChannelNode[] = [];
            for (const channel of account.channels) {
                const channelMatch = channel.label.toLowerCase().includes(normalizedSearch);
                const models = channel.models.filter((m) => m.name.toLowerCase().includes(normalizedSearch));
                if (siteMatch || accountMatch || channelMatch) {
                    channels.push(channel);
                } else if (models.length > 0) {
                    channels.push({ ...channel, models });
                }
            }
            if (siteMatch || accountMatch || channels.length > 0) {
                accounts.push({ ...account, channels });
            }
        }
        if (siteMatch || accounts.length > 0) {
            result.push({ ...site, accounts });
        }
    }
    return result;
}

function ModelPickerSection({
    modelChannels,
    selectedMembers,
    onAdd,
    onAutoAdd,
    autoAddDisabled,
    onChangeRoute,
    routeChangingKeys,
}: {
    modelChannels: LLMChannel[];
    selectedMembers: SelectedMember[];
    onAdd: (channel: LLMChannel) => void;
    onAutoAdd: () => void;
    autoAddDisabled: boolean;
    onChangeRoute: (channel: LLMChannel, routeType: SiteModelRouteType) => void;
    routeChangingKeys: Set<string>;
}) {
    const t = useTranslations('group');
    const [searchKeyword, setSearchKeyword] = useState('');
    const [expanded, setExpanded] = useState<Set<string>>(new Set());

    const selectedKeys = useMemo(() => new Set(selectedMembers.map(memberKey)), [selectedMembers]);
    const normalizedSearch = searchKeyword.trim().toLowerCase();

    const toggleExpanded = useCallback((key: string) => {
        setExpanded((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);

    const sites = useMemo(() => buildSiteTree(modelChannels), [modelChannels]);
    const filteredSites = useMemo(
        () => filterSiteTree(sites, normalizedSearch),
        [sites, normalizedSearch]
    );
    const forceExpand = normalizedSearch.length > 0;

    return (
        <div className="rounded-xl border border-border/50 bg-muted/30 flex flex-col min-h-0">
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-2 border-b border-border/30 bg-muted/50">
                <span className="min-w-0 justify-self-start text-sm font-medium text-foreground">
                    {t('form.addItem')}
                </span>

                <div className="relative justify-self-center w-30">
                    <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={searchKeyword}
                        onChange={(event) => setSearchKeyword(event.target.value)}
                        className="h-6 rounded-lg border-border/60 bg-background/70 pl-7 pr-2 text-xs shadow-none focus-visible:border-border/60 focus-visible:ring-0"
                        aria-label="search"
                    />
                </div>

                <button
                    type="button"
                    onClick={onAutoAdd}
                    className={cn(
                        'justify-self-end shrink-0 flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors',
                        autoAddDisabled
                            ? 'text-muted-foreground/50 cursor-not-allowed'
                            : 'hover:bg-muted text-muted-foreground hover:text-foreground'
                    )}
                    disabled={autoAddDisabled}
                    title={t('form.autoAdd')}
                >
                    <Sparkles className="size-3.5" />
                    <span>{t('form.autoAdd')}</span>
                </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2">
                {filteredSites.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                        暂无可添加的模型
                    </div>
                ) : (
                    <div className="w-full space-y-1.5">
                        <AnimatePresence initial={false}>
                            {filteredSites.map((site) => {
                            const siteModels = nodeModels(site);
                            const siteTotal = siteModels.length;
                            const siteSelected = countSelected(siteModels, selectedKeys);
                            const siteAvailable = siteTotal - siteSelected;
                            const siteExpanded = forceExpand || expanded.has(site.key);

                            return (
                                <AnimatedTreeItem key={site.key}>
                                    <TreeNodeButton
                                        expanded={siteExpanded}
                                        onClick={() => toggleExpanded(site.key)}
                                        label={site.label}
                                        count={{ available: siteAvailable, total: siteTotal }}
                                        variant="site"
                                    />

                                    <AnimatePresence initial={false}>
                                        {siteExpanded ? (
                                            <motion.div
                                                key="site-content"
                                                initial={{ height: 0, opacity: 0 }}
                                                animate={{ height: 'auto', opacity: 1 }}
                                                exit={{ height: 0, opacity: 0 }}
                                                transition={{ duration: 0.2, ease: 'easeOut' }}
                                                className="overflow-hidden"
                                            >
                                                <div className="mt-1 space-y-1 pl-4">
                                                    <AnimatePresence initial={false}>
                                                        {site.accounts.map((account) => {
                                                        const accModels = nodeModels(account);
                                                        const accSelectedCount = countSelected(accModels, selectedKeys);
                                                        const accAvailable = accModels.length - accSelectedCount;
                                                        const accExpanded = forceExpand || expanded.has(account.key);

                                                        return (
                                                            <AnimatedTreeItem key={account.key}>
                                                                <TreeNodeButton
                                                                    expanded={accExpanded}
                                                                    onClick={() => toggleExpanded(account.key)}
                                                                    label={account.label}
                                                                    count={{ available: accAvailable, total: account.modelCount }}
                                                                    variant="account"
                                                                />

                                                                <AnimatePresence initial={false}>
                                                                    {accExpanded ? (
                                                                        <motion.div
                                                                            key="account-content"
                                                                            initial={{ height: 0, opacity: 0 }}
                                                                            animate={{ height: 'auto', opacity: 1 }}
                                                                            exit={{ height: 0, opacity: 0 }}
                                                                            transition={{ duration: 0.2, ease: 'easeOut' }}
                                                                            className="overflow-hidden"
                                                                        >
                                                                            <div className="mt-1 space-y-1 pl-4">
                                                                                <AnimatePresence initial={false}>
                                                                                    {account.channels.map((channel) => {
                                                                                        const chSelected = channel.models.filter((m) => selectedKeys.has(memberKey(m))).length;
                                                                                        const chAvailable = channel.models.length - chSelected;
                                                                                        const chExpanded = forceExpand || expanded.has(channel.key);

                                                                                    return (
                                                                                        <AnimatedTreeItem key={channel.key}>
                                                                                            <TreeNodeButton
                                                                                                expanded={chExpanded}
                                                                                                onClick={() => toggleExpanded(channel.key)}
                                                                                                label={channel.label}
                                                                                                count={{ available: chAvailable, total: channel.models.length }}
                                                                                                variant="channel"
                                                                                            />

                                                                                            <AnimatePresence initial={false}>
                                                                                                {chExpanded ? (
                                                                                                    <motion.div
                                                                                                        key="channel-content"
                                                                                                        initial={{ height: 0, opacity: 0 }}
                                                                                                        animate={{ height: 'auto', opacity: 1 }}
                                                                                                        exit={{ height: 0, opacity: 0 }}
                                                                                                        transition={{ duration: 0.2, ease: 'easeOut' }}
                                                                                                        className="overflow-hidden"
                                                                                                    >
                                                                                                        <div className="mt-1 space-y-1 pl-4">
                                                                                                            {channel.models.map((m) => (
                                                                                                                <ModelRow
                                                                                                                    key={memberKey(m)}
                                                                                                                    model={m}
                                                                                                                    isSelected={selectedKeys.has(memberKey(m))}
                                                                                                                    onAdd={onAdd}
                                                                                                                    onChangeRoute={onChangeRoute}
                                                                                                                    routeChanging={routeChangingKeys.has(memberKey(m))}
                                                                                                                />
                                                                                                            ))}
                                                                                                        </div>
                                                                                                    </motion.div>
                                                                                                ) : null}
                                                                                            </AnimatePresence>
                                                                                        </AnimatedTreeItem>
                                                                                    );
                                                                                })}
                                                                            </AnimatePresence>
                                                                            </div>
                                                                        </motion.div>
                                                                    ) : null}
                                                                </AnimatePresence>
                                                            </AnimatedTreeItem>
                                                        );
                                                    })}
                                                    </AnimatePresence>
                                                </div>
                                            </motion.div>
                                        ) : null}
                                    </AnimatePresence>
                                </AnimatedTreeItem>
                            );
                            })}
                        </AnimatePresence>
                    </div>
                )}
            </div>
        </div>
    );
}

/** 节点下的全部模型（含子层展开），供计数与选中统计直接遍历。 */
function nodeModels(node: PickerSiteNode | PickerAccountNode | PickerChannelNode): LLMChannel[] {
    if ('models' in node) return node.models;
    if ('accounts' in node) return node.accounts.flatMap((a) => nodeModels(a));
    if ('channels' in node) return node.channels.flatMap((c) => c.models);
    return [];
}

function countSelected(models: LLMChannel[], selectedKeys: Set<string>): number {
    return models.reduce((acc, m) => acc + (selectedKeys.has(memberKey(m)) ? 1 : 0), 0);
}

/** 列表项增减时统一做高度 + 透明度过渡，避免协议切换导致树节点生硬替换。 */
function AnimatedTreeItem({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <motion.div
            layout
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className={cn('overflow-hidden', className)}
        >
            {children}
        </motion.div>
    );
}

function TreeNodeButton({
    expanded,
    onClick,
    label,
    count,
    variant,
}: {
    expanded: boolean;
    onClick: () => void;
    label: string;
    count: { available: number; total: number };
    variant: 'site' | 'account' | 'channel';
}) {
    const styles = {
        site: {
            row: 'w-full flex items-center gap-2 rounded-lg bg-muted px-2 py-2 text-left transition-colors hover:bg-muted/80',
            text: 'min-w-0 flex-1 truncate text-sm font-semibold text-foreground',
            count: 'shrink-0 text-xs tabular-nums text-muted-foreground',
            chevron: 'size-3.5',
        },
        account: {
            row: 'w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60',
            text: 'min-w-0 flex-1 truncate text-xs font-medium text-foreground/90',
            count: 'shrink-0 text-[10px] tabular-nums text-muted-foreground',
            chevron: 'size-3',
        },
        channel: {
            row: 'w-full flex items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/40',
            text: 'min-w-0 flex-1 truncate text-xs text-muted-foreground',
            count: 'shrink-0 text-[10px] tabular-nums text-muted-foreground/70',
            chevron: 'size-3',
        },
    }[variant];

    return (
        <button type="button" onClick={onClick} className={styles.row}>
            <ChevronDown
                className={cn(
                    styles.chevron,
                    'shrink-0 text-muted-foreground transition-transform',
                    expanded ? '' : '-rotate-90'
                )}
            />
            <span className={styles.text}>{label}</span>
            <span className={styles.count}>
                {count.available}/{count.total}
            </span>
        </button>
    );
}

function ModelRow({
    model,
    isSelected,
    onAdd,
    onChangeRoute,
    routeChanging,
}: {
    model: LLMChannel;
    isSelected: boolean;
    onAdd: (channel: LLMChannel) => void;
    onChangeRoute: (channel: LLMChannel, routeType: SiteModelRouteType) => void;
    routeChanging: boolean;
}) {
    const t = useTranslations('group');
    const commonT = useTranslations('common.copy');
    const { Avatar } = getModelIcon(model.name);
    const [, copyToClipboard] = useCopyToClipboard();
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        };
    }, []);

    // 与右侧已选列表的 sourceLabel 一致：站点渠道显示投影出的
    // 站点/账号/分组-协议 完整路径，手动渠道补充协议后缀。
    const isSiteChannel = model.site_id != null;
    const sourceLabel = [model.channel_name, isSiteChannel ? null : model.endpoint_type?.trim()]
        .filter(Boolean)
        .join(' · ');
    const currentRoute = siteRouteTypeFromEndpoint(model.endpoint_type);
    const canChangeRoute = isSiteChannel && model.site_account_id != null;
    const menuItemClass =
        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors';

    const handleCopy = useCallback(async () => {
        if (!model.name) return;
        try {
            await copyToClipboard(model.name);

            setCopied(true);
            toast.success(commonT('success'));

            if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
            copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
        } catch (error) {
            toast.error(commonT('failed'), {
                description: error instanceof Error ? error.message : String(error),
            });
        }
    }, [commonT, copyToClipboard, model.name]);

    return (
        <div
            className={cn(
                'w-full flex items-center gap-1 rounded-lg border border-border/50 bg-background px-1.5 py-1.5 transition-colors',
                !isSelected && 'hover:bg-muted'
            )}
        >
            <button
                type="button"
                onClick={() => !isSelected && onAdd(model)}
                disabled={isSelected}
                className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isSelected ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                )}
            >
                <Avatar size={16} />
                <span className="min-w-0 flex flex-col">
                    <span className="text-sm font-medium truncate leading-tight">{model.name}</span>
                    {sourceLabel && (
                        <span className="text-[10px] text-muted-foreground truncate leading-tight">{sourceLabel}</span>
                    )}
                </span>
            </button>

            <Popover>
                <PopoverTrigger asChild>
                    <button
                        type="button"
                        aria-label={t('form.moreActions')}
                        className={cn(
                            'shrink-0 rounded-md p-1 text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                            routeChanging ? 'cursor-wait opacity-70' : 'hover:bg-background hover:text-foreground'
                        )}
                    >
                        {routeChanging ? <Loader2 className="size-4 animate-spin" /> : <MoreHorizontal className="size-4" />}
                    </button>
                </PopoverTrigger>
                <PopoverContent
                    align="end"
                    side="bottom"
                    sideOffset={4}
                    className="w-52 rounded-xl border border-border/70 bg-card p-1 shadow-xl"
                >
                    <button
                        type="button"
                        onClick={() => !isSelected && onAdd(model)}
                        disabled={isSelected}
                        className={cn(
                            menuItemClass,
                            isSelected ? 'cursor-not-allowed text-muted-foreground/60' : 'text-foreground hover:bg-muted'
                        )}
                    >
                        {isSelected ? <Check className="size-3.5 text-primary" /> : <Plus className="size-3.5" />}
                        <span>{isSelected ? t('form.added') : t('form.add')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleCopy}
                        className={cn(menuItemClass, 'text-foreground hover:bg-muted')}
                    >
                        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
                            <AnimatePresence mode="wait" initial={false}>
                                {copied ? (
                                    <motion.span
                                        key="check"
                                        className="absolute inset-0 flex items-center justify-center"
                                        initial={{ scale: 0 }}
                                        animate={{ scale: 1 }}
                                        exit={{ scale: 0 }}
                                    >
                                        <Check className="size-3.5 text-primary" />
                                    </motion.span>
                                ) : (
                                    <motion.span
                                        key="copy"
                                        className="absolute inset-0 flex items-center justify-center"
                                        initial={{ scale: 0 }}
                                        animate={{ scale: 1 }}
                                        exit={{ scale: 0 }}
                                    >
                                        <Copy className="size-3.5" />
                                    </motion.span>
                                )}
                            </AnimatePresence>
                        </span>
                        <span>{t('detail.actions.copyName')}</span>
                    </button>

                    {canChangeRoute ? (
                        <>
                            <div className="my-1 h-px bg-border/60" />
                            <div className="px-2 pb-1 pt-0.5">
                                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                    {t('form.upstreamProtocol')}
                                </div>
                                <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground/80">
                                    {t('form.upstreamProtocolHint')}
                                </div>
                            </div>
                            {SITE_ROUTE_COLUMN_ORDER.map((routeType) => {
                                const active = currentRoute === routeType;
                                return (
                                    <button
                                        key={routeType}
                                        type="button"
                                        onClick={() => {
                                            if (!active && !routeChanging) onChangeRoute(model, routeType);
                                        }}
                                        disabled={active || routeChanging}
                                        className={cn(
                                            menuItemClass,
                                            active
                                                ? 'cursor-default text-primary'
                                                : routeChanging
                                                    ? 'cursor-wait text-muted-foreground/60'
                                                    : 'text-foreground hover:bg-muted'
                                        )}
                                    >
                                        <span className="flex-1">{routeTypeLabel(routeType)}</span>
                                        {active ? <Check className="size-3.5" /> : null}
                                    </button>
                                );
                            })}
                        </>
                    ) : null}
                </PopoverContent>
            </Popover>
        </div>
    );
}

function SortSection({
    members,
    onReorder,
    onRemove,
    onWeightChange,
    removingIds,
    showWeight,
    onClear,
}: {
    members: SelectedMember[];
    onReorder: (members: SelectedMember[]) => void;
    onRemove: (id: string) => void;
    onWeightChange: (id: string, weight: number) => void;
    removingIds: Set<string>;
    showWeight: boolean;
    onClear: () => void;
}) {
    const t = useTranslations('group');

    return (
        <div className="rounded-xl border border-border/50 bg-muted/30 flex flex-col min-h-0">
            <div className="flex items-center justify-between px-3 py-2 border-b border-border/30 bg-muted/50">
                <span className="text-sm font-medium text-foreground">
                    {t('form.items')}
                    {members.length > 0 && (
                        <span className="ml-1.5 text-xs text-muted-foreground font-normal">
                            ({members.length})
                        </span>
                    )}
                </span>
                <button
                    type="button"
                    onClick={onClear}
                    disabled={members.length === 0}
                    className={cn(
                        'flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors',
                        members.length === 0
                            ? 'text-muted-foreground/50 cursor-not-allowed'
                            : 'hover:bg-muted text-muted-foreground hover:text-foreground'
                    )}
                    title={t('form.clear')}
                >
                    <Trash2 className="size-3.5" />
                    <span>{t('form.clear')}</span>
                </button>
            </div>

            <div className="flex-1 min-h-0">
                <MemberList
                    members={members}
                    onReorder={onReorder}
                    onRemove={onRemove}
                    onWeightChange={onWeightChange}
                    removingIds={removingIds}
                    showWeight={showWeight}
                    showConfirmDelete={false}
                />
            </div>
        </div>
    );
}

export function GroupEditor({
    initial,
    submitText,
    submittingText,
    isSubmitting,
    onSubmit,
    onCancel,
    nameLabel,
}: {
    initial?: Partial<GroupEditorValues>;
    submitText: string;
    submittingText: string;
    isSubmitting: boolean;
    onSubmit: (values: GroupEditorValues) => void;
    onCancel?: () => void;
    nameLabel?: string;
}) {
    const t = useTranslations('group');
    const { data: modelChannels = [] } = useModelChannelList();
    const routeMutation = useUpdateAnySiteChannelModelRoute();

    const [groupName, setGroupName] = useState(initial?.name ?? '');
    const [matchRegex, setMatchRegex] = useState(initial?.match_regex ?? '');
    const [mode, setMode] = useState<GroupMode>((initial?.mode ?? 1) as GroupMode);
    const [firstTokenTimeOut, setFirstTokenTimeOut] = useState<number>(initial?.first_token_time_out ?? 0);
    const [sessionKeepTime, setSessionKeepTime] = useState<number>(initial?.session_keep_time ?? 0);
    const [retryEnabled, setRetryEnabled] = useState<boolean>(initial?.retry_enabled ?? false);
    const [maxRetries, setMaxRetries] = useState<number>(initial?.max_retries ?? 3);
    const [selectedMembers, setSelectedMembers] = useState<SelectedMember[]>(initial?.members ?? []);
    const [removingIds, setRemovingIds] = useState<Set<string>>(new Set());
    const [routeChangingKeys, setRouteChangingKeys] = useState<Set<string>>(new Set());

    // 渠道刷新后同步显示信息，保留当前编辑的成员顺序、权重与关联 ID。
    const currentMembers = useMemo<SelectedMember[]>(() => {
        const byKey = new Map(modelChannels.map((channel) => [memberKey(channel), channel]));
        return selectedMembers.map((member) => {
            const current = byKey.get(memberKey(member));
            return current
                ? { ...current, id: member.id, item_id: member.item_id, weight: member.weight }
                : member;
        });
    }, [modelChannels, selectedMembers]);

    const groupKey = normalizeKey(groupName);
    const regexKey = matchRegex.trim();

    const { matchedModelChannels, regexError } = useMemo(() => {
        const parseRegex = (input: string): RegExp => {
            const inlineMatch = input.match(/^\(\?([ism]+)\)(.+)$/);
            if (inlineMatch) {
                const flagMap: Record<string, string> = { i: 'i', s: 's', m: 'm' };
                const flags = inlineMatch[1].split('').map(f => flagMap[f] || '').join('');
                return new RegExp(inlineMatch[2], flags);
            }

            return new RegExp(input);
        };

        if (regexKey) {
            try {
                const re = parseRegex(regexKey);
                return { matchedModelChannels: modelChannels.filter((mc) => re.test(mc.name)), regexError: '' };
            } catch (e) {
                return { matchedModelChannels: [], regexError: (e as Error)?.message ?? 'Invalid regex' };
            }
        }
        if (!groupKey) return { matchedModelChannels: [], regexError: '' };
        return { matchedModelChannels: modelChannels.filter((mc) => matchesGroupName(mc.name, groupKey)), regexError: '' };
    }, [groupKey, regexKey, modelChannels]);

    const handleAddMember = useCallback((channel: LLMChannel) => {
        const key = memberKey(channel);
        setSelectedMembers((prev) => {
            if (prev.some((m) => m.id === key)) return prev;
            return [...prev, { ...channel, id: key, weight: 1 }];
        });
    }, []);

    const autoAddDisabled = useMemo(() => {
        if ((!regexKey && !groupKey) || regexError || matchedModelChannels.length === 0) return true;
        const existing = new Set(selectedMembers.map((m) => m.id));
        return matchedModelChannels.every((mc) => existing.has(memberKey(mc)));
    }, [groupKey, regexKey, regexError, matchedModelChannels, selectedMembers]);

    const handleAutoAdd = useCallback(() => {
        if (matchedModelChannels.length === 0) return;
        setSelectedMembers((prev) => {
            const existing = new Set(prev.map((m) => m.id));
            const toAdd = matchedModelChannels
                .filter((mc) => !existing.has(memberKey(mc)))
                .map((mc) => ({ ...mc, id: memberKey(mc), weight: 1 }));
            return toAdd.length ? [...prev, ...toAdd] : prev;
        });
    }, [matchedModelChannels]);

    const handleChangeRoute = useCallback((model: LLMChannel, routeType: SiteModelRouteType) => {
        const siteId = model.site_id;
        const accountId = model.site_account_id;
        if (siteId == null || accountId == null) return;
        if (siteRouteTypeFromEndpoint(model.endpoint_type) === routeType) return;

        const key = memberKey(model);
        if (routeChangingKeys.has(key)) return;

        setRouteChangingKeys((prev) => new Set(prev).add(key));
        routeMutation.mutate(
            {
                siteId,
                accountId,
                payload: [{
                    group_key: baseSiteGroupKey(model.site_group_key),
                    model_name: model.name,
                    route_type: routeType,
                }],
            },
            {
                onSuccess: (account) => {
                    const groups = account.groups ?? [];
                    const expectedGroupKey = baseSiteGroupKey(model.site_group_key);
                    const group = groups.find((item) => item.group_key === expectedGroupKey);
                    const updatedModel = (group?.models ?? []).find((item) => item.model_name === model.name && item.route_type === routeType);
                    const projectedChannelID = updatedModel?.projected_channel_id;
                    const projectedChannels = group?.projected_channels ?? [];
                    const projectedChannel = (projectedChannelID != null
                        ? projectedChannels.find((channel) => channel.channel_id === projectedChannelID)
                        : undefined)
                        ?? projectedChannels.find((channel) => channel.route_type === routeType);
                    if (projectedChannel) {
                        setSelectedMembers((prev) => prev.map((member) => member.id === key
                            ? {
                                ...member,
                                channel_id: projectedChannel.channel_id,
                                channel_name: projectedChannel.channel_name,
                                endpoint_type: routeType,
                                id: `${projectedChannel.channel_id}-${member.name}`,
                            }
                            : member));
                    }
                    toast.success(t('toast.protocolUpdated'), {
                        description: `${model.name} → ${routeTypeLabel(routeType)}`,
                    });
                },
                onError: (error) => {
                    toast.error(t('toast.protocolUpdateFailed'), { description: error.message });
                },
                onSettled: () => {
                    setRouteChangingKeys((prev) => {
                        const next = new Set(prev);
                        next.delete(key);
                        return next;
                    });
                },
            },
        );
    }, [routeMutation, routeChangingKeys, t]);

    const handleWeightChange = useCallback((id: string, weight: number) => {
        setSelectedMembers((prev) => prev.map((m) => m.id === id ? { ...m, weight } : m));
    }, []);

    const handleRemoveMember = useCallback((id: string) => {
        setRemovingIds((prev) => new Set(prev).add(id));
        setTimeout(() => {
            setSelectedMembers((prev) => prev.filter((m) => m.id !== id));
            setRemovingIds((prev) => { const n = new Set(prev); n.delete(id); return n; });
        }, 200);
    }, []);

    const handleClearMembers = useCallback(() => {
        setSelectedMembers([]);
        setRemovingIds(new Set());
    }, []);

    const isValid = groupKey.length > 0 && selectedMembers.length > 0 && !regexError;

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!isValid) return;
        onSubmit({
            name: groupName,
            match_regex: regexKey,
            mode,
            first_token_time_out: firstTokenTimeOut,
            session_keep_time: sessionKeepTime,
            retry_enabled: retryEnabled,
            max_retries: maxRetries,
            members: selectedMembers,
        });
    };


    return (
        <form onSubmit={handleSubmit} className="flex flex-col h-full min-h-0 ">
            <div className="flex-1 min-h-0 overflow-hidden px-1">
                <FieldGroup className="gap-4 flex flex-col min-h-0 h-full">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                        <Field>
                            <FieldLabel htmlFor="group-name">{nameLabel ?? t('form.name')}</FieldLabel>
                            <Input
                                id="group-name"
                                value={groupName}
                                onChange={(e) => setGroupName(e.target.value)}
                                className="rounded-xl"
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="group-match-regex">{t('form.matchRegex')}</FieldLabel>
                            <Input
                                id="group-match-regex"
                                value={matchRegex}
                                onChange={(e) => setMatchRegex(e.target.value)}
                                className="rounded-xl"
                                placeholder={t('form.matchRegexPlaceholder')}
                            />
                            {regexError && (
                                <p className="mt-1 text-xs text-destructive">
                                    {t('form.matchRegexInvalid')}: {regexError}
                                </p>
                            )}
                        </Field>

                        <Field>
                            <FieldLabel htmlFor="group-first-token-time-out">
                                {t('form.firstTokenTimeOut')}
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <HelpCircle className="size-4 text-muted-foreground cursor-help" />
                                        </TooltipTrigger>
                                        <TooltipContent>
                                            {t('form.firstTokenTimeOutHint')}
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </FieldLabel>
                            <Input
                                id="group-first-token-time-out"
                                type="number"
                                inputMode="numeric"
                                min={0}
                                step={1}
                                value={String(firstTokenTimeOut)}
                                onChange={(e) => {
                                    const raw = e.target.value;
                                    if (raw.trim() === '') {
                                        setFirstTokenTimeOut(0);
                                        return;
                                    }
                                    const n = Number.parseInt(raw, 10);
                                    setFirstTokenTimeOut(Number.isFinite(n) && n > 0 ? n : 0);
                                }}
                                className="rounded-xl"
                            />
                        </Field>

                        <Field>
                            <FieldLabel htmlFor="group-session-keep-time">
                                {t('form.sessionKeepTime')}
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <HelpCircle className="size-4 text-muted-foreground cursor-help" />
                                        </TooltipTrigger>
                                        <TooltipContent>
                                            {t('form.sessionKeepTimeHint')}
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </FieldLabel>
                            <Input
                                id="group-session-keep-time"
                                type="number"
                                inputMode="numeric"
                                min={0}
                                step={1}
                                value={String(sessionKeepTime)}
                                onChange={(e) => {
                                    const raw = e.target.value;
                                    if (raw.trim() === '') {
                                        setSessionKeepTime(0);
                                        return;
                                    }
                                    const n = Number.parseInt(raw, 10);
                                    setSessionKeepTime(Number.isFinite(n) && n > 0 ? n : 0);
                                }}
                                className="rounded-xl"
                            />
                        </Field>
                    </div>

                    {/* Mode + Retry Toggle */}
                    <div className="flex items-center gap-2">
                        <div className="flex gap-1 flex-1">
                            {([1, 2, 3, 4] as const).map((m) => (
                                <button
                                    key={m}
                                    type="button"
                                    onClick={() => setMode(m)}
                                    className={cn(
                                        'flex-1 py-1 text-xs rounded-lg transition-colors',
                                        mode === m ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
                                    )}
                                >
                                    {t(`mode.${MODE_LABELS[m]}`)}
                                </button>
                            ))}
                        </div>
                        <TooltipProvider>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <label className="flex items-center gap-1.5 shrink-0 cursor-pointer">
                                        <Switch
                                            checked={retryEnabled}
                                            onCheckedChange={setRetryEnabled}
                                        />
                                        <span className="text-xs text-muted-foreground">{t('form.retryEnabled')}</span>
                                    </label>
                                </TooltipTrigger>
                                <TooltipContent>
                                    {t('form.retryEnabledHint')}
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        {retryEnabled && (
                            <TooltipProvider>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <label className="flex items-center gap-1.5 shrink-0">
                                            <Input
                                                type="number"
                                                inputMode="numeric"
                                                min={1}
                                                step={1}
                                                value={String(maxRetries)}
                                                onChange={(e) => {
                                                    const raw = e.target.value;
                                                    if (raw.trim() === '') { setMaxRetries(1); return; }
                                                    const n = Number.parseInt(raw, 10);
                                                    setMaxRetries(Number.isFinite(n) && n > 0 ? n : 1);
                                                }}
                                                className="w-16 h-7 rounded-lg text-xs text-center"
                                            />
                                            <span className="text-xs text-muted-foreground">{t('form.maxRetries')}</span>
                                        </label>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        {t('form.maxRetriesHint')}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                    </div>

                    <div className="flex-1 min-h-0">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 h-full min-h-0">
                            <ModelPickerSection
                                modelChannels={modelChannels}
                                selectedMembers={currentMembers}
                                onAdd={handleAddMember}
                                onAutoAdd={handleAutoAdd}
                                autoAddDisabled={autoAddDisabled}
                                onChangeRoute={handleChangeRoute}
                                routeChangingKeys={routeChangingKeys}
                            />
                            <SortSection
                                members={currentMembers}
                                onReorder={setSelectedMembers}
                                onRemove={handleRemoveMember}
                                onWeightChange={handleWeightChange}
                                removingIds={removingIds}
                                showWeight={mode === 4}
                                onClear={handleClearMembers}
                            />
                        </div>
                    </div>
                </FieldGroup>
            </div>

            <div className="mt-auto shrink-0 px-1 pt-4">
                <div className="flex gap-2">
                    {onCancel && (
                        <Button type="button" variant="secondary" className="flex-1 rounded-xl h-11" onClick={onCancel}>
                            {t('detail.actions.cancel')}
                        </Button>
                    )}
                    <Button
                        type="submit"
                        disabled={!isValid || isSubmitting}
                        className="flex-1 rounded-xl h-11"
                    >
                        {isSubmitting ? submittingText : submitText}
                    </Button>
                </div>
            </div>
        </form>
    );
}

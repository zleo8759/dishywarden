// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Server-side message catalog for alert pushes (email / webhook). These
 * messages leave the server without passing through a browser,
 * so the frontend t() can't localize them; the language comes from the notify
 * config's `lang` instead. Keys mirror the frontend's dot-key style.
 */

import { ALERT_TEXTS } from './alert-texts.js';

export const NOTIFY_LANGS = ['zh', 'en', 'ja', 'ko', 'vi', 'fr', 'de'] as const;
export type NotifyLang = (typeof NOTIFY_LANGS)[number];

/** Default push language. zh keeps the labels existing deployments already get. */
export const DEFAULT_NOTIFY_LANG: NotifyLang = 'zh';

export type PushMessageKey =
  | 'push.title'
  | 'push.time'
  | 'push.severity'
  | 'push.module'
  | 'push.type'
  | 'push.detail'
  | 'push.cause'
  | 'push.solution'
  | 'push.dashboard'
  | 'push.viewDashboard'
  | 'push.status'
  | 'push.status.active'
  | 'push.status.ongoing'
  | 'push.status.resolved'
  | 'push.sev.critical'
  | 'push.sev.warning'
  | 'push.sev.info';

const MESSAGES: Record<NotifyLang, Record<PushMessageKey, string>> = {
  zh: {
    'push.title': 'Starlink 监控告警',
    'push.time': '时间',
    'push.severity': '级别',
    'push.module': '模块',
    'push.type': '类型',
    'push.detail': '详情',
    'push.cause': '原因',
    'push.solution': '处理建议',
    'push.dashboard': '面板',
    'push.viewDashboard': '查看监控面板',
    'push.status': '状态',
    'push.status.active': '活跃',
    'push.status.ongoing': '持续中',
    'push.status.resolved': '已恢复',
    'push.sev.critical': '严重',
    'push.sev.warning': '警告',
    'push.sev.info': '信息',
  },
  en: {
    'push.title': 'Starlink Monitor Alert',
    'push.time': 'Time',
    'push.severity': 'Severity',
    'push.module': 'Module',
    'push.type': 'Type',
    'push.detail': 'Details',
    'push.cause': 'Cause',
    'push.solution': 'Suggested fix',
    'push.dashboard': 'Dashboard',
    'push.viewDashboard': 'Open dashboard',
    'push.status': 'Status',
    'push.status.active': 'Active',
    'push.status.ongoing': 'Still active',
    'push.status.resolved': 'Resolved',
    'push.sev.critical': 'Critical',
    'push.sev.warning': 'Warning',
    'push.sev.info': 'Info',
  },
  ja: {
    'push.title': 'Starlink 監視アラート',
    'push.time': '時刻',
    'push.severity': '重大度',
    'push.module': 'モジュール',
    'push.type': '種別',
    'push.detail': '詳細',
    'push.cause': '原因',
    'push.solution': '対処方法',
    'push.dashboard': 'ダッシュボード',
    'push.viewDashboard': 'ダッシュボードを開く',
    'push.status': '状態',
    'push.status.active': 'アクティブ',
    'push.status.ongoing': '継続中',
    'push.status.resolved': '復旧済',
    'push.sev.critical': '重大',
    'push.sev.warning': '警告',
    'push.sev.info': '情報',
  },
  ko: {
    'push.title': 'Starlink 모니터링 알림',
    'push.time': '시간',
    'push.severity': '심각도',
    'push.module': '모듈',
    'push.type': '유형',
    'push.detail': '상세',
    'push.cause': '원인',
    'push.solution': '조치 방법',
    'push.dashboard': '대시보드',
    'push.viewDashboard': '대시보드 열기',
    'push.status': '상태',
    'push.status.active': '활성',
    'push.status.ongoing': '지속 중',
    'push.status.resolved': '해결됨',
    'push.sev.critical': '심각',
    'push.sev.warning': '경고',
    'push.sev.info': '정보',
  },
  vi: {
    'push.title': 'Cảnh báo giám sát Starlink',
    'push.time': 'Thời gian',
    'push.severity': 'Mức độ',
    'push.module': 'Mô-đun',
    'push.type': 'Loại',
    'push.detail': 'Chi tiết',
    'push.cause': 'Nguyên nhân',
    'push.solution': 'Cách xử lý',
    'push.dashboard': 'Bảng điều khiển',
    'push.viewDashboard': 'Mở bảng điều khiển',
    'push.status': 'Trạng thái',
    'push.status.active': 'Đang hoạt động',
    'push.status.ongoing': 'Vẫn đang diễn ra',
    'push.status.resolved': 'Đã khôi phục',
    'push.sev.critical': 'Nghiêm trọng',
    'push.sev.warning': 'Cảnh báo',
    'push.sev.info': 'Thông tin',
  },
  fr: {
    'push.title': 'Alerte de surveillance Starlink',
    'push.time': 'Heure',
    'push.severity': 'Gravité',
    'push.module': 'Module',
    'push.type': 'Type',
    'push.detail': 'Détails',
    'push.cause': 'Cause',
    'push.solution': 'Action conseillée',
    'push.dashboard': 'Tableau de bord',
    'push.viewDashboard': 'Ouvrir le tableau de bord',
    'push.status': 'Statut',
    'push.status.active': 'Actif',
    'push.status.ongoing': 'Toujours en cours',
    'push.status.resolved': 'Résolu',
    'push.sev.critical': 'Critique',
    'push.sev.warning': 'Avertissement',
    'push.sev.info': 'Info',
  },
  de: {
    'push.title': 'Starlink-Überwachungsalarm',
    'push.time': 'Zeit',
    'push.severity': 'Schweregrad',
    'push.module': 'Modul',
    'push.type': 'Typ',
    'push.detail': 'Details',
    'push.cause': 'Ursache',
    'push.solution': 'Empfohlene Maßnahme',
    'push.dashboard': 'Dashboard',
    'push.viewDashboard': 'Dashboard öffnen',
    'push.status': 'Status',
    'push.status.active': 'Aktiv',
    'push.status.ongoing': 'Dauert an',
    'push.status.resolved': 'Behoben',
    'push.sev.critical': 'Kritisch',
    'push.sev.warning': 'Warnung',
    'push.sev.info': 'Info',
  },
};

export function isNotifyLang(v: unknown): v is NotifyLang {
  return typeof v === 'string' && (NOTIFY_LANGS as readonly string[]).includes(v);
}

/** Resolve a push message key for a language, falling back to English. */
export function pushText(lang: NotifyLang, key: PushMessageKey): string {
  return MESSAGES[lang]?.[key] ?? MESSAGES.en[key];
}

export interface AlertText {
  /** The alert's name; the type id when the type has no text. */
  name: string;
  /** What the alert means; empty when unknown. */
  cause: string;
  /** Suggested fix; empty when unknown. */
  solution: string;
}

/** Name, cause and suggested fix of an alert type in a language, falling back
 *  to English. The texts are the UI's own (see scripts/gen-alert-texts.mjs). */
export function alertText(lang: NotifyLang, type: string): AlertText {
  const hit = ALERT_TEXTS[lang]?.[type] ?? ALERT_TEXTS.en?.[type];
  return hit
    ? { name: hit[0] || type, cause: hit[1], solution: hit[2] }
    : { name: type, cause: '', solution: '' };
}

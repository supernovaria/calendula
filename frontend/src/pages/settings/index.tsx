/**
 * Settings (UI-SPEC 2.7, UI-DESIGN 6): Google accounts, notifications, appearance,
 * signed-in devices, and a way into Advanced (/settings/advanced: invitations config, system).
 */
import type { PageDef, SubPageDef } from '../../app/router';
import { Icon } from '../../components/icons';
import { AppLink, PageHeader } from '../../components/Page';
import { AccountsCard } from './accounts';
import { Advanced } from './advanced';
import { AppearanceCard } from './appearance';
import { DevicesCard } from './devices';
import { NotificationsCard } from './notifications';
import './settings.css';

function Settings() {
  return (
    <>
      <PageHeader title="Settings" />
      <AccountsCard />
      <NotificationsCard />
      <AppearanceCard />
      <DevicesCard />
      <AppLink to="/settings/advanced" class="card advanced-link">
        <span class="set-text">
          <span class="set-label">Advanced</span>
          <span class="meta">Invitation settings, errors, the job queue, recent runs, API use</span>
        </span>
        <Icon name="chevron-right" size={16} />
      </AppLink>
    </>
  );
}

export const page: PageDef = {
  id: 'settings', path: '/settings', title: 'Settings', icon: 'settings', key: '4', component: Settings,
  keywords: ['google', 'accounts', 'connect', 'reconnect', 'notifications', 'push', 'alerts', 'quiet hours', 'appearance', 'theme', 'dark', 'devices', 'sessions', 'sign out'],
};

export const subpages: SubPageDef[] = [
  { pattern: '/settings/advanced', parent: 'settings', title: 'Advanced settings', component: Advanced,
    keywords: ['errors', 'queue', 'jobs', 'runs', 'api use', 'watched calendars', 'invitations', 'pace', 'invite address', 'time zone'] },
];

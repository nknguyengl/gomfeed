'use client';

import type { AccountAssignment, AgentSummary } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { FormField } from '@/components/app/form-field';
import { OptionSelect, type SelectOption } from '@/components/app/option-select';
import { useProfileName } from '@/lib/agent-display';

const UNASSIGNED = '';

/** The workspace's active agents as select options: host, owner and status. */
export function useAgentOptions(agents: readonly AgentSummary[]): SelectOption<string>[] {
  const t = useTranslations();
  return agents
    .filter((agent) => agent.status !== 'revoked')
    .map((agent) => ({
      value: agent.id,
      label: t('accounts.assignment.option', {
        hostname: agent.hostname,
        owner: agent.owner.name ?? t('agents.formerMember'),
        status: t(`agents.status.${agent.status}`),
      }),
    }));
}

export interface AssignmentPickerProps {
  /** Every agent of the workspace; revoked ones are never offered. */
  agents: readonly AgentSummary[];
  value: AccountAssignment | null;
  onChange: (value: AccountAssignment | null) => void;
}

/**
 * Agent then profile: the profile list only ever holds the profiles the chosen agent enrolled
 * with, which is all the hub accepts. Picking another agent selects its first profile.
 */
export function AssignmentPicker({ agents, value, onChange }: AssignmentPickerProps) {
  const t = useTranslations();
  const profileName = useProfileName();
  const active = agents.filter((agent) => agent.status !== 'revoked');
  const agentOptions = useAgentOptions(agents);
  const chosen = value ? active.find((agent) => agent.id === value.agentId) : undefined;
  return (
    <>
      <FormField label={t('accounts.assignment.agent')}>
        {(control) => (
          <OptionSelect
            id={control.id}
            className="w-full"
            value={chosen?.id ?? UNASSIGNED}
            onValueChange={(next) => {
              const agent = active.find((a) => a.id === next);
              const profile = agent?.profiles[0];
              onChange(agent && profile ? { agentId: agent.id, profile } : null);
            }}
            options={[{ value: UNASSIGNED, label: t('accounts.unassigned') }, ...agentOptions]}
          />
        )}
      </FormField>
      {chosen && value ? (
        <FormField label={t('accounts.assignment.profile')}>
          {(control) => (
            <OptionSelect
              id={control.id}
              className="w-full"
              value={value.profile}
              onValueChange={(profile) => onChange({ agentId: chosen.id, profile })}
              options={chosen.profiles.map((profile) => ({ value: profile, label: profileName(profile) }))}
            />
          )}
        </FormField>
      ) : null}
    </>
  );
}

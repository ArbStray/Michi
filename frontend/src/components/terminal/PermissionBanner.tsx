import { useId, type CSSProperties, type ReactNode } from 'react';
import { permissionSourceLabel } from 'michi-shared';
import type { PermissionRequest } from '../../state/chatTypes';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { Button } from '../ui/controls';
import { CommandDetail } from './CommandDetail';
import { useApprovalArm } from './approvalArm';
import { permissionChoices, permissionDecisionLook, permissionDesktopChoices, permissionOptionLabel as optionLabel, type PermissionCopy } from './permissionCopy';

/** A request as the banner shows it: an Agent Run's requests have no runtime request number. */
export type BannerPermission = Omit<PermissionRequest, 'requestId'> & { requestId?: number };

interface PermissionBannerProps {
  permission: BannerPermission;
  /** The words to show (permissionCopy): the action, then the command and folder. Absent: the request's own title and detail. */
  copy?: PermissionCopy;
  onRespond: (optionId: string) => void;
  readOnly?: boolean;
  /** The pane's reading column (TPane's innerWrap): the bar's content lines up with the transcript above it. */
  contentStyle?: CSSProperties;
  /** One line beside the command and folder, such as the reason a Bot gave for its recommendation (D16). */
  note?: ReactNode;
}

export default function PermissionBanner({ permission, copy, onRespond, readOnly = false, contentStyle, note }: PermissionBannerProps) {
  const headline = copy?.headline ?? permission.title;
  const detail = copy ? copy.detail : permission.detail;
  const { reject: rejectOptions, allow: allowOptions } = permissionChoices(permission.options);
  const hasTrustChoices = allowOptions.some((o) => o.kind === 'allow_session');
  const hasAlwaysChoices = allowOptions.some((o) => o.kind === 'allow_always');
  const scopeId = useId();
  // The desktop draws one primary choice (owner 2026-12-23); the phone keeps the declines first, all alike.
  const phone = usePhoneLayout();
  // The bar takes the composer's place, and the next request takes this one's: a click answers only once
  // the request has been there a moment, and only a single one (approvalArm.ts). A request is the same
  // one as the store judges it (chatReducers samePermission): number, tool call and title.
  const mayAnswer = useApprovalArm(`${permission.requestId ?? ''}\n${permission.toolCallId ?? ''}\n${permission.title}`);
  const scopeStyle = { color: 'var(--term-muted)', fontSize: 'var(--fs-sm)', fontFamily: 'var(--ui-font)' };

  return (
    <div
      role="group"
      aria-label="Permission request"
      style={{
        // The fill runs the pane's width; the content keeps the transcript's gutter and column.
        borderTop: '1px solid var(--term-line)',
        padding: '12px var(--pane-gutter)',
        background: 'var(--term-alt)',
        flexShrink: 0,
      }}
    >
      <div className="t-permission-body" style={contentStyle}>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        style={{
          fontSize: 'var(--fs-md)',
          fontWeight: 600,
          color: 'var(--term-fg)',
          fontFamily: 'var(--ui-font)',
        }}
      >
        {headline}
        {readOnly && <span className="sr-only"> — Viewing only; another window must respond.</span>}
        <div
          data-testid="permission-source"
          style={{ fontWeight: 400, color: 'var(--term-muted)', fontSize: 'var(--fs-sm)', marginTop: 4 }}
        >
          {permissionSourceLabel(permission.source)}
        </div>
      </div>
      {detail && (
        <CommandDetail
          className="t-permission-detail"
          style={{
            margin: 0,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            border: '1px solid var(--term-line)',
            borderRadius: 'var(--ui-radius)',
            padding: '8px 10px',
            background: 'var(--term-bg)',
            color: 'var(--term-muted)',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--fs-sm)',
            lineHeight: 1.45,
          }}
        >
          {detail}
        </CommandDetail>
      )}
      {note && <div data-permission-note="" style={{ ...scopeStyle, color: 'var(--term-fg)' }}>{note}</div>}
      {/* The desktop's Always allow says its reach in its own words. */}
      {hasAlwaysChoices && phone && <div id={`${scopeId}-always`} style={scopeStyle}>
        Always allow covers this tool in this chat only.
      </div>}
      {hasTrustChoices && <div id={`${scopeId}-trust`} style={scopeStyle}>
        Trust covers all tools until this session is recreated or its permissions change.
      </div>}
      <div className="t-permission-choices">
        {readOnly ? (
          <div
            style={{
              fontFamily: 'var(--ui-font)',
              fontSize: 'var(--fs-sm)',
              color: 'var(--term-muted)',
            }}
          >
            Viewing only — another window must respond
          </div>
        ) : !phone ? (
          // Allow once, Deny, then the choices that last as small words at the row's end (permissionDesktopChoices).
          permissionDesktopChoices(permission.options).map((o) => {
            const look = permissionDecisionLook(o.kind);
            return (
              <Button
                key={o.optionId}
                variant={look.variant}
                size="decision"
                className={look.className}
                disabled={o.disabled}
                aria-describedby={o.kind === 'allow_session' ? `${scopeId}-trust` : undefined}
                title={o.disabled ? 'The runtime did not provide a stable tool name. Allow this request once or trust this session.' : undefined}
                onClick={(event) => { if (mayAnswer(event)) onRespond(o.optionId); }}
              >
                {optionLabel(permission, o, { desktop: true })}
              </Button>
            );
          })
        ) : (
        <>
        <div className="t-permission-group t-permission-group--deny">
          {rejectOptions.map((o) => (
            <Button
              key={o.optionId}
              variant="secondary"
              size="decision"
              className="t-permission-choice t-permission-choice--deny"
              disabled={o.disabled}
              onClick={(event) => { if (mayAnswer(event)) onRespond(o.optionId); }}
            >
              {optionLabel(permission, o)}
            </Button>
          ))}
        </div>
        <div className="t-permission-group t-permission-group--allow">
          {allowOptions.map((o) => {
            return (
              <Button
                key={o.optionId}
                variant="secondary"
                size="decision"
                className="t-permission-choice"
                disabled={o.disabled}
                aria-describedby={o.kind === 'allow_always' ? `${scopeId}-always` : o.kind === 'allow_session' ? `${scopeId}-trust` : undefined}
                title={o.disabled ? 'The runtime did not provide a stable tool name. Allow this request once or trust this session.' : undefined}
                onClick={(event) => { if (mayAnswer(event)) onRespond(o.optionId); }}
              >
                {optionLabel(permission, o)}
              </Button>
            );
          })}
        </div>
        </>
        )}
      </div>
      </div>
    </div>
  );
}

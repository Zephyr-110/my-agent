import { platform } from '../../platform/index.ts';

export function LoginAccountFields({ registering, loading, succeeded }: {
  registering: boolean;
  loading: boolean;
  succeeded: boolean;
}) {
  return (
    <fieldset disabled={loading || succeeded} className="grid min-w-0 gap-2">
      {registering && (
        <label className="login-terminal-muted grid gap-1">
          邀请码
          <input
            className="login-options-input"
            name="invite_code"
            autoComplete="off"
            required
            maxLength={128}
            autoFocus={platform.allowsAutoFocus}
          />
        </label>
      )}
      <label className="login-terminal-muted grid gap-1">
        用户名
        <input
          className="login-options-input" name="username" autoComplete="username" autoCapitalize="none"
          pattern="[A-Za-z0-9_\-]{3,64}" title="3–64 个字母、数字、下划线或连字符"
          required maxLength={64} autoFocus={platform.allowsAutoFocus && !registering}
        />
      </label>
      <label className="login-terminal-muted grid gap-1">
        密码
        <input
          className="login-options-input" name="password" type="password"
          autoComplete={registering ? 'new-password' : 'current-password'} required minLength={8} maxLength={256}
        />
      </label>
      <button type="submit" className="login-submit-btn mt-1 justify-self-start" disabled={loading || succeeded}>
        {loading ? '校验中' : registering ? '注册并领猫' : '登录'}
      </button>
    </fieldset>
  );
}

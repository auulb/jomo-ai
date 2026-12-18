import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { RedeemResponse, VipAlertSummary, VipMeResponse } from '@shared/index';
import {
  ANONYMOUS_VIP_ME,
  deleteVipAccount,
  fetchVipMe,
  logoutVipSession,
  redeemVipCode,
  requestVipOtp,
  verifyVipOtp,
} from './vip-api-client';

export interface UseVipSessionParams {
  basePath: string;
  onProStatusChange?: (nextSession: VipMeResponse, prevIsPro: boolean) => void;
}

export function useVipSession({ basePath, onProStatusChange }: UseVipSessionParams) {
  const [vipSession, setVipSession] = useState<VipMeResponse>(ANONYMOUS_VIP_ME);
  const [apiAvailable, setApiAvailable] = useState<boolean>(true);
  const [sessionLoaded, setSessionLoaded] = useState<boolean>(false);

  const isProRef = useRef<boolean>(false);
  const githubOauthEnabledRef = useRef<boolean>(false);
  const onChangeRef = useRef(onProStatusChange);
  onChangeRef.current = onProStatusChange;

  const applySession = useCallback((nextSession: VipMeResponse) => {
    const prevIsPro = isProRef.current;
    isProRef.current = nextSession.isPro;
    githubOauthEnabledRef.current = nextSession.github_oauth_enabled;
    setVipSession(nextSession);
    if (prevIsPro !== nextSession.isPro) {
      onChangeRef.current?.(nextSession, prevIsPro);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchVipMe(basePath).then((res) => {
      if (cancelled) return;
      setApiAvailable(res.available);
      setSessionLoaded(true);
      applySession(res.session);
    });
    return () => {
      cancelled = true;
    };
  }, [basePath, applySession]);

  const redeem = useCallback(
    async (
      email: string,
      code: string,
    ): Promise<{ ok: true; data: RedeemResponse } | { ok: false; error: string }> => {
      const result = await redeemVipCode(basePath, email, code);
      if (result.ok) {
        setApiAvailable(true);
        applySession(result.data.account);
      }
      return result;
    },
    [basePath, applySession],
  );

  const sendOtp = useCallback(
    async (email: string) => {
      return requestVipOtp(basePath, email);
    },
    [basePath],
  );

  const verifyOtp = useCallback(
    async (email: string, code: string) => {
      const result = await verifyVipOtp(basePath, email, code);
      if (result.ok) {
        setApiAvailable(true);
        applySession(result.session);
      }
      return result;
    },
    [basePath, applySession],
  );

  const logout = useCallback(async () => {
    await logoutVipSession(basePath);
    applySession({
      ...ANONYMOUS_VIP_ME,
      github_oauth_enabled: githubOauthEnabledRef.current,
    });
  }, [basePath, applySession]);

  const deleteAccount = useCallback(async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    const result = await deleteVipAccount(basePath);
    if (result.ok) {
      applySession({
        ...ANONYMOUS_VIP_ME,
        github_oauth_enabled: githubOauthEnabledRef.current,
      });
    }
    return result;
  }, [basePath, applySession]);

  const markHasApiToken = useCallback(() => {
    setVipSession((prev) => (prev.hasApiToken ? prev : { ...prev, hasApiToken: true }));
  }, []);

  const updateAlertSummary = useCallback((alert: VipAlertSummary | null) => {
    setVipSession((prev) => ({ ...prev, alert }));
  }, []);

  return {
    vipSession,
    apiAvailable,
    sessionLoaded,
    redeem,
    sendOtp,
    verifyOtp,
    logout,
    deleteAccount,
    markHasApiToken,
    updateAlertSummary,
  };
}

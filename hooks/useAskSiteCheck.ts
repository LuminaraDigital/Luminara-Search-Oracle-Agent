import { useCallback, useRef } from 'react';
import { shouldAskForSite } from '../services/chat/askSiteCheck';
import { readLastBoardDomain } from '../services/audit/findingBoardService';

/**
 * Whether Ask should reply "which site?" itself instead of sending the message to the model.
 * It asks once per chat. `reset` starts a new chat. `hasProject` can need a network read, so it
 * runs only for a first message that names no site and when nothing local names one.
 */
export function useAskSiteCheck(input: { profileNamed: boolean; hasProject: () => Promise<boolean> }) {
  const { profileNamed, hasProject } = input;
  const asked = useRef(false);

  const asksWhichSite = useCallback(async (content: string, priorMessages: number): Promise<boolean> => {
    if (!shouldAskForSite({ content, priorMessages, alreadyAsked: asked.current })) return false;
    if (profileNamed || readLastBoardDomain() || (await hasProject())) return false;
    asked.current = true;
    return true;
  }, [profileNamed, hasProject]);

  const reset = useCallback(() => {
    asked.current = false;
  }, []);

  return { asksWhichSite, reset };
}

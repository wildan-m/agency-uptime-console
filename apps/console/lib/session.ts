import { cookies } from 'next/headers';

export const SESSION_COOKIE = 'uc_session';

export const settings = {
  apiUrl: process.env.API_URL ?? 'http://localhost:3421',
  authMode: process.env.AUTH_MODE === 'cognito' ? 'cognito' : 'local',
  localIdpUrl: process.env.LOCAL_IDP_URL ?? 'http://localhost:3421/local-idp',
  cognitoRegion: process.env.COGNITO_REGION ?? 'eu-west-1',
  cognitoClientId: process.env.COGNITO_CLIENT_ID ?? '',
} as const;

export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

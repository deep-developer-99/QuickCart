import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getMessaging } from "firebase-admin/messaging";
import { stagingExternalIntegrationsDisabled } from "./stagingSafety";

const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");

if (!stagingExternalIntegrationsDisabled && (!projectId || !clientEmail || !privateKey)) {
  throw new Error("Firebase Admin environment variables are missing");
}

const firebaseAdminApp = stagingExternalIntegrationsDisabled
  ? null
  : getApps().length > 0
    ? getApps()[0]
    : initializeApp({
        credential: cert({
          projectId: projectId!,
          clientEmail: clientEmail!,
          privateKey: privateKey!,
        }),
      });

export const firebaseAdminAuth = stagingExternalIntegrationsDisabled
  ? ({
      verifyIdToken: async () => {
        throw new Error("Firebase authentication is disabled in staging.");
      },
    } as unknown as ReturnType<typeof getAuth>)
  : getAuth(firebaseAdminApp!);
export const firebaseAdminMessaging = stagingExternalIntegrationsDisabled
  ? ({
      sendEachForMulticast: async (message: { tokens: string[] }) => ({
        successCount: 0,
        failureCount: message.tokens.length,
        responses: message.tokens.map(() => ({
          success: false,
          error: { code: "quickcart/staging-notifications-disabled" },
        })),
      }),
    } as unknown as ReturnType<typeof getMessaging>)
  : getMessaging(firebaseAdminApp!);

export default firebaseAdminApp;

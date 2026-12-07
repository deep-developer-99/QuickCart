import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, inMemoryPersistence, setPersistence, signOut, type Auth } from "firebase/auth";
import { getMessaging, isSupported, type Messaging } from "firebase/messaging";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const stagingExternalIntegrationsDisabled =
  import.meta.env.VITE_DISABLE_EXTERNAL_INTEGRATIONS === "true";
let app: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
export let firebaseConfigurationError: Error | null = null;

if (!stagingExternalIntegrationsDisabled) {
  try {
    const missingFields = Object.entries(firebaseConfig)
      .filter(([, value]) => typeof value !== "string" || value.trim().length === 0)
      .map(([field]) => field);
    if (missingFields.length > 0) {
      throw new Error(`Missing Firebase configuration fields: ${missingFields.join(", ")}`);
    }

    app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    firebaseAuth = getAuth(app);
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;
    firebaseConfigurationError = new Error(
      code
        ? `Firebase authentication could not initialize (${code}).`
        : "Firebase authentication could not initialize because its client configuration is invalid.",
    );
    app = null;
    firebaseAuth = null;
    console.warn(firebaseConfigurationError.message);
  }
}

export { firebaseAuth };

// Firebase is used only to verify a Google identity before exchanging its ID
// token for the QuickCart session. Keep the browser session memory-only and
// migrate/sign out older persisted sessions through the official SDK.
let firebaseSessionInitialization: Promise<void> | null = null;
export const clearFirebaseAuthSession = async (): Promise<void> => {
  if (!firebaseAuth) return;
  await setPersistence(firebaseAuth, inMemoryPersistence);
  if (firebaseAuth.currentUser) await signOut(firebaseAuth);
};

export const initializeFirebaseAuthSession = (): Promise<void> => {
  if (!firebaseAuth) return Promise.resolve();
  if (!firebaseSessionInitialization) {
    firebaseSessionInitialization = clearFirebaseAuthSession().catch((error: unknown) => {
      firebaseSessionInitialization = null;
      throw error;
    });
  }
  return firebaseSessionInitialization;
};

let messagingPromise: Promise<Messaging | null> | null = null;

export const getFirebaseMessaging = async (): Promise<Messaging | null> => {
  if (!app) return null;
  if (!messagingPromise) {
    messagingPromise = isSupported()
      .then((supported) => (supported ? getMessaging(app) : null))
      .catch((error) => {
        console.error("Firebase Messaging is not supported:", error);
        return null;
      });
  }

  return messagingPromise;
};

export default app;

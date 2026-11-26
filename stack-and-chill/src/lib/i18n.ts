/**
 * Small translation layer. Keys are the English strings themselves, so any string that has no translation simply shows in English
 * (no blank labels, no key names leaking into the UI). The choice is stored on this device and sets <html lang>.
 * Coverage is the app chrome: navigation, page titles, sign-in, settings and common buttons. Other strings stay English until added.
 */
import { useSyncExternalStore } from "react";

export const LOCALES = [
  { id: "en", label: "English" }, { id: "es", label: "Español" }, { id: "fr", label: "Français" }, { id: "pt", label: "Português" }, { id: "de", label: "Deutsch" },
] as const;
export type Locale = (typeof LOCALES)[number]["id"];

const T: Record<Exclude<Locale, "en">, Record<string, string>> = {
  es: { Home: "Inicio", Explore: "Explorar", Alerts: "Avisos", Messages: "Mensajes", Communities: "Comunidades", Avatar: "Avatar", Settings: "Ajustes", Profile: "Perfil", "Avatar studio": "Estudio de avatar", "New post": "Nueva publicación",
    "For you": "Para ti", Following: "Siguiendo", Latest: "Reciente", "Welcome back": "Te damos la bienvenida", "Create your account": "Crea tu cuenta", "Reset your password": "Restablece tu contraseña", "E-mail": "Correo electrónico", Password: "Contraseña",
    "Sign in": "Iniciar sesión", "Sign out": "Cerrar sesión", "Create account": "Crear cuenta", "Create an account": "Crear una cuenta", "Send reset link": "Enviar enlace", "Back to sign in": "Volver a iniciar sesión", "Forgot password?": "¿Olvidaste la contraseña?",
    Appearance: "Apariencia", Notifications: "Notificaciones", Security: "Seguridad", "Privacy and data": "Privacidad y datos", Account: "Cuenta", Language: "Idioma", "This device": "Este dispositivo", "Install the app": "Instalar la app", "Push notifications": "Notificaciones push",
    "Save profile": "Guardar perfil", Cancel: "Cancelar", Save: "Guardar", Search: "Buscar", "New group": "Nuevo grupo", Accent: "Color de acento", Simulated: "Simulado", "Upload your own photo": "Sube tu propia foto", "Replace photo": "Cambiar foto", "Use drawn avatar": "Usar avatar dibujado", "Turn on for this device": "Activar en este dispositivo", "Turn off on this device": "Desactivar en este dispositivo", Install: "Instalar" },
  fr: { Home: "Accueil", Explore: "Explorer", Alerts: "Alertes", Messages: "Messages", Communities: "Communautés", Avatar: "Avatar", Settings: "Réglages", Profile: "Profil", "Avatar studio": "Studio d’avatar", "New post": "Nouvelle publication",
    "For you": "Pour vous", Following: "Abonnements", Latest: "Récent", "Welcome back": "Bon retour", "Create your account": "Créez votre compte", "Reset your password": "Réinitialisez votre mot de passe", "E-mail": "E-mail", Password: "Mot de passe",
    "Sign in": "Se connecter", "Sign out": "Se déconnecter", "Create account": "Créer un compte", "Create an account": "Créer un compte", "Send reset link": "Envoyer le lien", "Back to sign in": "Retour à la connexion", "Forgot password?": "Mot de passe oublié ?",
    Appearance: "Apparence", Notifications: "Notifications", Security: "Sécurité", "Privacy and data": "Confidentialité et données", Account: "Compte", Language: "Langue", "This device": "Cet appareil", "Install the app": "Installer l’app", "Push notifications": "Notifications push",
    "Save profile": "Enregistrer le profil", Cancel: "Annuler", Save: "Enregistrer", Search: "Rechercher", "New group": "Nouveau groupe", Accent: "Couleur d’accent", Simulated: "Simulé", "Upload your own photo": "Importer votre photo", "Replace photo": "Remplacer la photo", "Use drawn avatar": "Utiliser l’avatar dessiné", "Turn on for this device": "Activer sur cet appareil", "Turn off on this device": "Désactiver sur cet appareil", Install: "Installer" },
  pt: { Home: "Início", Explore: "Explorar", Alerts: "Alertas", Messages: "Mensagens", Communities: "Comunidades", Avatar: "Avatar", Settings: "Configurações", Profile: "Perfil", "Avatar studio": "Estúdio de avatar", "New post": "Nova publicação",
    "For you": "Para você", Following: "Seguindo", Latest: "Recentes", "Welcome back": "Bem-vindo de volta", "Create your account": "Crie sua conta", "Reset your password": "Redefina sua senha", "E-mail": "E-mail", Password: "Senha",
    "Sign in": "Entrar", "Sign out": "Sair", "Create account": "Criar conta", "Create an account": "Criar uma conta", "Send reset link": "Enviar link", "Back to sign in": "Voltar para entrar", "Forgot password?": "Esqueceu a senha?",
    Appearance: "Aparência", Notifications: "Notificações", Security: "Segurança", "Privacy and data": "Privacidade e dados", Account: "Conta", Language: "Idioma", "This device": "Este dispositivo", "Install the app": "Instalar o app", "Push notifications": "Notificações push",
    "Save profile": "Salvar perfil", Cancel: "Cancelar", Save: "Salvar", Search: "Buscar", "New group": "Novo grupo", Accent: "Cor de destaque", Simulated: "Simulado", "Upload your own photo": "Envie sua própria foto", "Replace photo": "Trocar foto", "Use drawn avatar": "Usar avatar desenhado", "Turn on for this device": "Ativar neste dispositivo", "Turn off on this device": "Desativar neste dispositivo", Install: "Instalar" },
  de: { Home: "Start", Explore: "Entdecken", Alerts: "Hinweise", Messages: "Nachrichten", Communities: "Communities", Avatar: "Avatar", Settings: "Einstellungen", Profile: "Profil", "Avatar studio": "Avatar-Studio", "New post": "Neuer Beitrag",
    "For you": "Für dich", Following: "Folge ich", Latest: "Neueste", "Welcome back": "Willkommen zurück", "Create your account": "Konto erstellen", "Reset your password": "Passwort zurücksetzen", "E-mail": "E-Mail", Password: "Passwort",
    "Sign in": "Anmelden", "Sign out": "Abmelden", "Create account": "Konto erstellen", "Create an account": "Konto erstellen", "Send reset link": "Link senden", "Back to sign in": "Zurück zur Anmeldung", "Forgot password?": "Passwort vergessen?",
    Appearance: "Darstellung", Notifications: "Mitteilungen", Security: "Sicherheit", "Privacy and data": "Datenschutz und Daten", Account: "Konto", Language: "Sprache", "This device": "Dieses Gerät", "Install the app": "App installieren", "Push notifications": "Push-Mitteilungen",
    "Save profile": "Profil speichern", Cancel: "Abbrechen", Save: "Speichern", Search: "Suchen", "New group": "Neue Gruppe", Accent: "Akzentfarbe", Simulated: "Simuliert", "Upload your own photo": "Eigenes Foto hochladen", "Replace photo": "Foto ersetzen", "Use drawn avatar": "Gezeichneten Avatar nutzen", "Turn on for this device": "Auf diesem Gerät aktivieren", "Turn off on this device": "Auf diesem Gerät deaktivieren", Install: "Installieren" },
};

const KEY = "sc.locale";
const isLocale = (v: unknown): v is Locale => LOCALES.some((l) => l.id === v);
function initial(): Locale {
  try { const s = localStorage.getItem(KEY); if (isLocale(s)) return s; } catch { /* storage unavailable */ }
  const nav = typeof navigator !== "undefined" ? (navigator.language || "en").slice(0, 2).toLowerCase() : "en";
  return isLocale(nav) ? nav : "en";
}
let current: Locale = initial();
const listeners = new Set<() => void>();
const apply = () => { if (typeof document !== "undefined") document.documentElement.lang = current; };
apply();

export const getLocale = () => current;
export function setLocale(l: Locale) { current = l; try { localStorage.setItem(KEY, l); } catch { /* ignore */ } apply(); listeners.forEach((f) => f()); }
export function t(s: string): string { return current === "en" ? s : T[current][s] ?? s; }
/** Re-renders the caller when the language changes. Call once near the root. */
export function useLocale(): Locale { return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, getLocale, getLocale); }

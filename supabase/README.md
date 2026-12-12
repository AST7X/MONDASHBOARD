# Serveur du Dashboard (Supabase, projet WebCraftStudio)

Tout est rangé dans le schéma `dashboard`, séparé du reste du projet et non exposé par l'API.

- **Synchronisation** : `dash_get`, `dash_put`, `dash_backups`, `dash_backup_get`. Les données sont chiffrées (AES-GCM) sur l'appareil avant l'envoi ; le serveur ne voit que du texte illisible. Une sauvegarde par jour est gardée 30 jours.
- **Notifications appli fermée** : l'appli s'abonne avec `dash_push_set`. La fonction `functions/dash-push` est appelée toutes les 15 min par `pg_cron` (`dashboard.tick()`) et envoie les notifications (médias, matin, rappels de projets, habitudes, bilan du dimanche). Les clés VAPID sont générées par la fonction elle-même et restent dans `dashboard.config`.

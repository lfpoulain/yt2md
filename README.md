<p align="center">
  <img src="docs/images/banner.svg" alt="YT2MD : transformez une chaîne YouTube en corpus texte, entièrement sur votre PC" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="Licence MIT" src="https://img.shields.io/badge/licence-MIT-23563d"></a>
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?logo=windows&logoColor=white">
  <img alt="NVIDIA CUDA 12.8" src="https://img.shields.io/badge/NVIDIA-CUDA%2012.8-76B900?logo=nvidia&logoColor=white">
  <img alt="Node.js 24.2+" src="https://img.shields.io/badge/Node.js-24.2%2B-339933?logo=nodedotjs&logoColor=white">
  <img alt="Python 3.11–3.13" src="https://img.shields.io/badge/Python-3.11%E2%80%933.13-3776AB?logo=python&logoColor=white">
  <img alt="100 % local" src="https://img.shields.io/badge/inf%C3%A9rence-100%20%25%20locale-23563d">
</p>

<p align="center">
  <b>Transformez une chaîne YouTube en corpus texte exploitable par une IA, entièrement sur votre PC.</b>
</p>

YT2MD télécharge des vidéos YouTube, les transcrit mot à mot avec horodatage, décrit ce qu'on y voit à l'écran, puis exporte le tout en Markdown, JSON et JSONL, prêt à être injecté dans un RAG, un assistant ou un moteur de recherche. Aucune clé API, aucun service cloud : les modèles tournent sur votre carte graphique NVIDIA.

- 🎙️ **Transcription** avec Qwen3-ASR, langue imposée (français par défaut) et horodatage de chaque mot
- 👁️ **Analyse visuelle** avec Qwen3.5-9B : description de l'image et du texte affiché, toutes les 7 secondes
- 📚 **Bibliothèque par chaîne** : collez le lien d'une vidéo, d'une chaîne ou d'une playlist, cochez, transcrivez
- ⏸️ **Pause et reprise** à tout moment, même après redémarrage, sans refaire le travail déjà fait
- 📦 **Exports** Markdown lisible, JSON structuré, corpus JSONL et téléchargement ZIP
- 📈 **Journal en direct** avec barres de progression et temps restant, dans le terminal et dans l'interface

<p align="center">
  <img src="docs/images/screenshot-channel.png" alt="Page d’une chaîne : vidéos transcrites ou à traiter, sélection multiple" width="100%">
</p>

> Le téléchargement des vidéos et l'installation initiale des modèles nécessitent Internet. Toute l'inférence se fait ensuite en local.

## Sommaire

- [Aperçu](#aperçu)
- [Configuration requise](#configuration-requise)
- [Installation](#installation)
- [Utilisation](#utilisation)
- [Commentaires YouTube](#commentaires-youtube)
- [Fichiers produits](#fichiers-produits)
- [Configuration](#configuration)
- [Fonctionnement détaillé](#fonctionnement-détaillé)
- [Journal du traitement](#journal-du-traitement)
- [Développement et tests](#développement-et-tests)
- [Crédits](#crédits)

## Aperçu

<p align="center">
  <img src="docs/images/pipeline.svg" alt="Pipeline : YouTube, yt-dlp et FFmpeg, puis Qwen3-ASR pour l’audio et Qwen3.5 pour l’image, fusionnés en Markdown, JSON et JSONL" width="100%">
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/screenshot-library.png" alt="Bibliothèque : une carte par chaîne avec le nombre de vidéos transcrites"></td>
    <td width="50%"><img src="docs/images/screenshot-run.png" alt="Traitement en cours : progression vidéo par vidéo et journal en direct"></td>
  </tr>
  <tr>
    <td align="center"><b>Bibliothèque</b> : une carte par chaîne ou playlist</td>
    <td align="center"><b>Traitement</b> : pause, reprise et journal en direct</td>
  </tr>
</table>

<sub>Captures réalisées avec des chaînes fictives et des moteurs simulés (<code>npm run docs:screenshots</code>).</sub>

## Configuration requise

| Élément | Requis                                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------- |
| Système | Windows 10/11 (testé), 64 bits                                                                                         |
| GPU     | NVIDIA avec **au moins 10 Go de VRAM libre**, pilote compatible CUDA 12.8 (développé et mesuré sur une RTX 4090 24 Go) |
| Node.js | 24.2 ou plus récent                                                                                                    |
| Python  | 3.11 à 3.13 (3.12 conseillé)                                                                                           |
| FFmpeg  | `ffmpeg` et `ffprobe` accessibles dans le `PATH`                                                                       |
| Disque  | environ **15 Go** pour les modèles, plus les vidéos en cours de traitement                                             |

## Installation

```powershell
git clone https://github.com/lfpoulain/yt2md.git
cd yt2md
npm install
Copy-Item .env.example .env
npm run python:setup
npm run models:download
npm run doctor
```

- `python:setup` crée un environnement Python isolé dans `.venv` et y installe PyTorch 2.11 CUDA 12.8. Votre Python système n'est jamais modifié. Si un PyTorch CUDA compatible est déjà installé, `npm run python:setup -- --reuse-system-torch` évite de le télécharger à nouveau.
- `models:download` récupère Qwen3-ASR, son aligneur, Qwen3.5-9B quantifié en Q4_K_M et le moteur llama.cpp CUDA. Les fichiers sont vérifiés par SHA-256 et leurs révisions verrouillées.
- `doctor` vérifie les outils, CUDA et la présence des modèles.

## Utilisation

```powershell
npm run dev
```

Ouvrez <http://127.0.0.1:5174>. L'interface a cinq pages :

- **Bibliothèque** : un champ unique accepte le lien d'une vidéo, d'une chaîne (`@nom`) ou d'une playlist. Une carte par chaîne indique les vidéos transcrites, en erreur et connues.
- **Page d'une chaîne** : les vidéos dans l'ordre YouTube, avec miniature, durée, vues et état. Un bandeau « Commentaires YouTube » indique combien de vidéos ont leurs commentaires et permet de les collecter pour cette chaîne. Filtres, recherche, sélection multiple, puis **Transcrire**. La suite de la chaîne se charge au défilement ou d'un coup avec **Charger toute la chaîne**.
- **Traitement** : avancement vidéo par vidéo, pause, reprise et journal en direct.
- **Tâches** : chaînes à collecter, planification quotidienne de la [collecte des commentaires](#commentaires-youtube), lancement à la demande et historique des lancements.
- **Réglages** : clé d'API YouTube et adresse de Ragator. Ni cette page ni la page Tâches ne démarrent le moteur local.

Pour une version compilée : `npm run build` puis `npm start`, l'interface est alors servie sur <http://127.0.0.1:3002>.

### Si YouTube bloque les téléchargements

Après de longues séries, YouTube peut répondre « Sign in to confirm you're not a bot » ou renvoyer des erreurs 429/403. Le traitement se met alors **en pause automatiquement** au lieu d'échouer sur toutes les vidéos restantes ; **Reprendre** relance celles qui manquent. Le blocage se lève en général en quelques heures. Pour l'éviter, ajoutez dans `.env` :

```env
YT_DLP_COOKIES_FROM_BROWSER=firefox
```

yt-dlp lira alors YouTube avec le compte connecté dans Firefox. Sous Windows, Chrome, Edge et Brave verrouillent leurs cookies : préférez Firefox ou un fichier exporté (`YT_DLP_COOKIES=cookies.txt`). Ce fichier contient vos identifiants de session : ne le partagez jamais.

## Commentaires YouTube

```powershell
npm run comments
```

Cette commande collecte les commentaires publics des vidéos et écrit un fichier `outputs/comments--ID.json` par vidéo. Elle tourne sans les modèles, et se lance de trois façons : à la main, depuis la page **Tâches**, ou chaque jour par le serveur lui-même (voir [Lancement quotidien](#lancement-quotidien)).

Vidéos concernées : par défaut, celles qui sont transcrites ici (qui ont un `outputs/video--ID.json`). Si des chaînes sont cochées dans la page **Tâches** (ou par la case « Collecte quotidienne » de la page d'une chaîne), ce sont toutes les vidéos listées pour ces chaînes dans la bibliothèque, transcrites ici ou non ; ouvrez la chaîne dans l'interface pour mettre sa liste à jour.

Elle lit YouTube par l'API officielle (YouTube Data API v3) avec une clé, et non par yt-dlp : des milliers de lectures de commentaires par jour finiraient par bloquer aussi le téléchargement des vidéos.

| Option          | Effet                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------- |
| `--channel NOM` | Seulement cette chaîne de la bibliothèque (nom, partie du nom ou identifiant), répétable |
| `--video ID`    | Une seule vidéo, relue même si rien n'a changé. Pratique pour essayer                    |
| `--dry-run`     | Dit ce qui serait collecté, sans rien écrire ni envoyer                                  |
| `--send-all`    | Renvoie à Ragator tous les fichiers de commentaires existants                            |

Les options se placent après `--` : `npm run comments -- --video ID`.

### Créer la clé d'API

1. Ouvrez <https://console.cloud.google.com/> et créez un projet (ou choisissez-en un). Aucun moyen de paiement n'est demandé.
2. **API et services → Bibliothèque** : cherchez « YouTube Data API v3 », puis **Activer**.
3. **API et services → Identifiants → Créer des identifiants → Clé API**.
4. Dans les réglages de la clé, **Restrictions relatives aux API** : limitez-la à « YouTube Data API v3 ». Ne choisissez pas la restriction « Sites web » : la commande n'est pas un navigateur et serait refusée.
5. Collez la clé dans la page **Réglages** de l'interface, ou ajoutez-la dans `.env` :

```env
YOUTUBE_API_KEY=votre-clé
```

La page Réglages enregistre ses valeurs dans `settings.local.json`, à la racine du projet ; une valeur enregistrée là remplace celle de `.env`. Les deux fichiers sont ignorés par git. La clé n'est jamais réaffichée par l'interface, ni écrite dans un journal, un message d'erreur ou un fichier produit. Sans clé, la commande s'arrête avec un message, sans aucun appel ; `--dry-run` donne alors une estimation à partir des fichiers locaux.

### Ce qui est relu, et le quota

L'API accorde par défaut 10 000 unités par jour, et chaque appel en coûte une. À chaque lancement, la commande demande d'abord le compteur de commentaires de toutes les vidéos (une unité pour 50 vidéos), puis ne relit que celles :

- qui n'ont pas encore de fichier ;
- dont le compteur a changé depuis la dernière collecte ;
- dont la dernière collecte a plus de 30 jours, pour rattraper les textes modifiés et les suppressions qui ne changent pas le compteur.

La lecture d'une vidéo coûte une unité par page de 100 fils de discussion, plus une unité par fil de plus de 5 réponses. Si le quota s'épuise, la commande s'arrête proprement : les fichiers déjà écrits restent, le bilan dit combien de vidéos n'ont pas été traitées, et le lancement suivant reprend par celles qui attendent depuis le plus longtemps. Le quota repart à minuit, heure du Pacifique (9 h en France).

Un fichier n'est écrit que si toutes les pages de la vidéo ont été lues sans erreur : sinon le fichier précédent est conservé tel quel. Une vidéo dont les commentaires sont désactivés n'a pas de fichier, et le bilan la signale. Supprimer une vidéo dans l'interface supprime aussi son fichier de commentaires. La mémoire des collectes (compteur et date par vidéo) est dans `cache/comments/state.json` ; la supprimer fait simplement tout relire.

Le bilan affiché à la fin donne les vidéos examinées, recollectées, inchangées et en échec, les unités consommées et les fichiers envoyés. Le code de sortie est non nul si une vidéo a échoué ou si un envoi a été refusé.

### Envoi à Ragator

Les fichiers `comments--ID.json` suivent le format qu'ingère [Ragator](https://github.com/lfpoulain/ragator) (`docs/comments.schema.json`). Pour que la commande les lui remette elle-même, indiquez son adresse dans la page **Réglages**, ou dans `.env` :

```env
RAGATOR_URL=http://adresse-du-nas:port
RAGATOR_PASSWORD=mot-de-passe-de-ragator
```

`RAGATOR_PASSWORD` n'est utile que si Ragator en demande un. Après la collecte, chaque fichier que Ragator n'a pas encore reçu lui est envoyé, puis une mise à jour lui est demandée si au moins un fichier est nouveau ou modifié. Un envoi qui échoue est repris au lancement suivant. Un fichier de plus de 16 Mio dépasse la limite de dépôt de Ragator : il n'est pas envoyé et le bilan le dit. Sans adresse, rien n'est envoyé.

Ragator doit être dans une version qui accepte les fichiers de commentaires : une version plus ancienne les refuse, et la commande le signale.

### Lancement quotidien

Dans la page **Tâches**, cochez les chaînes à collecter, choisissez une heure puis **Planifier chaque jour**. Le serveur de yt2md lance alors la collecte lui-même chaque jour à cette heure (heure de la machine) : il doit être en marche, par `npm run dev` ou `npm start`. S'il était arrêté à l'heure prévue, la collecte part dans la minute qui suit son redémarrage. Le bouton **Lancer maintenant** fait la même chose à la demande.

La page affiche l'**historique** de tous les lancements, qu'ils viennent de la planification, de la page ou de la ligne de commande : périmètre, vidéos recollectées, commentaires, échecs, quota consommé, envoi à Ragator et résultat. Il est conservé dans `logs/comments-runs.jsonl`.

Sans serveur en marche, `npm run comments` peut aussi être programmé par un outil extérieur (cron, planificateur de tâches).

## Fichiers produits

```text
outputs/
  video--ID.md          # Transcription et observations visuelles, lisibles
  video--ID.json        # Export structuré (schéma 2.0)
  video--ID.local.json  # Provenance détaillée : modèles, révisions, temps en millisecondes
  comments--ID.json     # Commentaires publics de la vidéo (npm run comments)
```

Toutes les données restent dans le dossier du projet (`outputs/`, `cache/`, `logs/`, `models/`), qui sont ignorés par git. Le serveur refuse tout chemin de données qui en sortirait, y compris par lien symbolique.

### Format JSON

Les fichiers `video--ID.json` suivent le schéma 2.0 hérité du projet YT-RAG d'origine (`docs/corpus.schema.json`, exemple dans `docs/examples/video.json`) : `source`, `publicStats`, `youtubeDescription`, `transcript`, `visualSegments`, `quality`… Pour rester compatibles avec les consommateurs de ce schéma, quelques constantes historiques sont conservées telles quelles, comme `provenance.transcriptionSource: "gemini_video"`, alors qu'aucun service externe n'est appelé. `provenance.model` indique les modèles locaux réellement utilisés ; les détails complets sont dans `video--ID.local.json`, qui n'est pas incorporé au corpus JSONL.

Le JSON principal stocke les temps en secondes entières. Il n'y a pas de diarisation : `speaker` vaut `Indéterminé` et `speakerId` vaut `null`.

## Configuration

La configuration passe par `.env` ; seuls les réglages de la collecte des commentaires peuvent aussi se saisir dans la page Réglages. Chaque réglage a une valeur par défaut, et [`.env.example`](.env.example) les liste tous, commentés et regroupés. Ne décommentez que ce que vous changez, puis redémarrez le serveur.

Réglages les plus utiles :

| Variable                      | Défaut  | Rôle                                                                                             |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `ASR_LANGUAGE`                | `fr`    | Langue parlée imposée : `fr`, `en`, `de`, `es`, `it`, `pt`, `ru`, `zh`, `yue`, ou `auto`         |
| `ASR_CONTEXT`                 | `title` | Transmet le titre et la chaîne au modèle pour mieux écrire noms propres et marques               |
| `ASR_COMPILE`                 | `true`  | Compile le décodeur audio : environ 2,8× plus rapide, rentable dès 8 minutes d'audio             |
| `VIDEO_GROUP_FRAMES`          | `7`     | Nombre d'images (1 par seconde) analysées ensemble                                               |
| `KEEP_MEDIA`                  | `false` | Conserve vidéos, WAV et captures après export                                                    |
| `LOG_LEVEL`                   | `info`  | `debug` pour tout voir, `warn` ou `error` pour réduire                                           |
| `YT_DLP_COOKIES_FROM_BROWSER` | —       | Voir [Si YouTube bloque les téléchargements](#si-youtube-bloque-les-téléchargements)             |
| `YOUTUBE_API_KEY`             | —       | Clé de l'API YouTube pour `npm run comments`, voir [Commentaires YouTube](#commentaires-youtube) |
| `RAGATOR_URL`                 | —       | Adresse du Ragator qui reçoit les fichiers de commentaires                                       |
| `RAGATOR_PASSWORD`            | —       | Mot de passe de ce Ragator, s'il en demande un                                                   |
| `COMMENTS_CHANNELS`           | —       | Identifiants des chaînes de la bibliothèque à collecter, séparés par des virgules                |

Les binaires externes peuvent être indiqués avec `PYTHON_BINARY`, `YT_DLP_BINARY`, `FFMPEG_BINARY` et `FFPROBE_BINARY`.

## Fonctionnement détaillé

### Pipeline

| Étape                  | Traitement                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------- |
| Catalogue              | yt-dlp : URL, titre, chaîne, date, description et statistiques publiques                |
| Téléchargement         | yt-dlp : vidéo jusqu'à 1080p et piste audio, en privilégiant la piste originale         |
| Préparation            | FFmpeg : audio mono 16 kHz et une capture JPEG par seconde, décodées par le GPU (NVDEC) |
| Transcription          | `Qwen/Qwen3-ASR-1.7B-hf` en BF16, langue imposée, silences écartés par Silero           |
| Horodatage des mots    | `Qwen/Qwen3-ForcedAligner-0.6B-hf` : alignement forcé de chaque mot, au pas de 80 ms    |
| Observations visuelles | `Qwen/Qwen3.5-9B` en GGUF Q4_K_M via llama.cpp CUDA : séquences vidéo de 7 s à 1 fps    |
| Export                 | JSON, Markdown déterministe et JSONL pour le corpus                                     |

Les modèles audio et vidéo ne sont jamais chargés en même temps : Qwen3-ASR et l'aligneur (environ 6 Go) traitent l'audio, sont déchargés, puis Qwen3.5 analyse l'image. Le worker exige 10 Gio de VRAM libre avant de charger Qwen3.5 ; fermez les autres applications gourmandes si besoin.

### Transcription

Qwen3-ASR accepte une **langue imposée** : sa réponse est préremplie avec la langue choisie, il ne peut donc pas basculer dans une autre langue au milieu d'une phrase, un défaut constaté avec d'autres modèles sur des vidéos françaises.

1. **Parole** : Silero détecte la parole dans chaque morceau de 60 s ; les silences ne sont pas envoyés au modèle.
2. **Contexte** : le titre et la chaîne aident à orthographier noms propres et marques.
3. **Budget** : le nombre de tokens est borné selon la durée. Une sortie qui l'atteint est traitée comme une boucle et relancée segment par segment, jamais exportée.
4. **Ponctuation** : un long segment sans ponctuation est redécoupé au plus grand silence et retranscrit.
5. **Horodatage** : l'aligneur donne le début et la fin de chaque mot, sans jamais modifier le texte reconnu.

Avec `ASR_COMPILE=true`, seul le décodeur de texte passe par `torch.compile`. La toute première compilation prend environ 5 minutes, puis environ 1 min 30 s à chaque lancement grâce au cache `cache/torch-compile`. Sans Triton, le worker transcrit sans compiler et le signale.

### Analyse visuelle

Les captures sont assemblées en un court MP4 sans perte et envoyées à Qwen3.5 comme une **vraie entrée vidéo**, avec la transcription du passage correspondant. Le modèle produit uniquement `title`, `visualDescription`, `screenText` et `uncertainties`, sous forme de JSON contraint par grammaire. Il ne réécrit jamais les paroles. Un JSON incomplet n'est jamais complété artificiellement : il est relancé une fois avec plus de marge, sinon signalé.

Sur une RTX 4090, ce moteur atteint environ **120 tokens/s**, soit 2 à 3 s par groupe de 7 images. Le protocole et les moteurs comparés sont dans [docs/VISION_PERFORMANCE.md](docs/VISION_PERFORMANCE.md) et [benchmarks/vision](benchmarks/vision/README.md). À 1 image par seconde, un élément affiché moins d'une seconde peut être manqué.

Le moteur Transformers reste disponible en repli : `VISION_BACKEND=transformers`, puis `npm run models:download -- vision`.

### Reprise et caches

Chaque morceau audio et chaque groupe vidéo terminé est sauvegardé. **Mettre en pause** arrête le worker et ses processus ; **Reprendre**, y compris après redémarrage, réutilise tout ce qui est en cache. Changer de modèle, de langue ou de réglage invalide uniquement les caches concernés : modifier les réglages visuels conserve les transcriptions audio.

Après un export réussi, les fichiers média temporaires sont supprimés ; les transcriptions en cache restent, ce qui permet de reconstruire les exports.

## Journal du traitement

Le terminal et la page **Traitement** affichent la même vue lisible, avec une barre de progression par étape :

```
17:06:23  ▶ Vidéo 1/1 · Titre de la vidéo  VIDEO_ID
17:06:28  ✓ Téléchargement terminé  4,1 s · 147 Mo
17:07:54  ◆ Transcription Qwen3-ASR  21 morceaux
17:09:55    Transcription    █████████░░░░░░░░░░░  42 %  9/21 · 09:01 / 20:08 · reste ~42 s
17:14:00    Analyse visuelle ██████████░░░░░░░░░░  50 %  87/173 · 10:09 / 20:08 · reste ~3 min 19 s
17:17:12  ▶ Vidéo terminée en 10 min 49 s  0,54 × la durée de la vidéo · audio 2 min 36 s · vision 6 min 41 s
```

Le détail technique (chaque appel FFmpeg, VRAM libre et allouée, débit de génération…) est enregistré en JSONL dans `logs/runs/`, et visible avec le filtre **Tous les messages techniques** ou `LOG_LEVEL=debug`. Les transcriptions et prompts ne sont pas recopiés dans le journal, et les clés et paramètres d'URL y sont masqués.

## Développement et tests

```powershell
npm run check            # typecheck, tests TypeScript et Python
npm run build
npm run smoke:media      # FFmpeg réel sur des clips générés
npm run smoke:processors # vrais processeurs audio/vidéo, sans les poids
npm run smoke:ui         # interface dans Edge avec moteurs simulés (après un build)
npm run docs:screenshots # régénère les captures du README (docs/images)
```

Les tests ne nécessitent pas les poids des modèles. Ils couvrent le schéma JSON, les exports, la bibliothèque, la pause et la reprise, les caches et les horodatages ; ils ne mesurent pas la qualité de transcription ou de vision.

Pour tester l'inférence réelle sur une vidéo déjà en cache :

```powershell
.venv\Scripts\python.exe -X utf8 scripts/smoke_asr.py --audio cache/ID/media/audio.wav --start 59 --seconds 62
.venv\Scripts\python.exe -X utf8 scripts/smoke_vision.py --video-id ID
```

Structure du code :

```text
server/   API, catalogue YouTube et exports (TypeScript, Express)
client/   Interface (React, Vite)
worker/   Pipeline audio et vidéo (Python, PyTorch, llama.cpp)
scripts/  Installation, diagnostic et vérifications
```

## Crédits

- [Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B-hf) et [Qwen3-ForcedAligner-0.6B](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B-hf) ([rapport technique](https://arxiv.org/abs/2601.21337))
- [Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B) et sa [conversion GGUF par Unsloth](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF)
- [llama.cpp](https://github.com/ggml-org/llama.cpp), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org), [Silero VAD](https://github.com/snakers4/silero-vad), [Transformers](https://github.com/huggingface/transformers)

Les modèles sont soumis à leurs propres licences, consultables sur leurs fiches. Respectez les conditions d'utilisation de YouTube et les droits des créateurs des vidéos que vous traitez.

## Licence

[MIT](LICENSE)

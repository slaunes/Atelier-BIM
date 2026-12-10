# Atelier BIM

Ouvrez `Atelier-BIM.html` dans un navigateur récent. L’application démarre vide de tout projet 3D et elle traite les fichiers de votre ordinateur et initialise la visionneuse 3D uniquement après l’ouverture d’un modèle. WebGL 2 est nécessaire pour l’aperçu 3D.

![La turbine de démonstration dans la visionneuse 3D d’Atelier-BIM](docs/screenshot.webp)

## Ouvrir un fichier

| Entrée | Comment l’ouvrir |
| --- | --- |
| IFC | Directement. La visionneuse lit les objets, leur géométrie et les propriétés BIM. |
| FBX, 3DS, STL | Directement. Le STL est interprété en millimètres par défaut. En 3DS, vérifiez l’unité source dans **Projet**. |
| OBJ + MTL | Sélectionnez l’OBJ, le MTL et les textures ensemble. Vous pouvez aussi déposer le dossier s’il contient un seul modèle. |
| DWG et DXF | Les plans 2D s’ouvrent dans l’aperçu de plans. Les faces 3D s’ouvrent dans la visionneuse. |
| DWG 3D avec solides ACIS | Exportez les solides vers STL dans AutoCAD avec `STLOUT`, puis ouvrez le STL. |
| SKP | Sur Mac, le convertisseur fourni utilise le lecteur SketchUp d’une installation compatible de Cinema 4D. Depuis SketchUp Pro, vous pouvez aussi exporter en FBX. |
| GSM | Chargez et placez l’objet dans Archicad, puis exportez la vue 3D en IFC. |
| RFA | Dans Revit sur Windows, la commande **Atelier BIM - Exporter une famille** prépare un paquet `.bim.json` à ouvrir dans l’application. |
| GLB, glTF, PLY, 3MF | Directement. Sélectionnez aussi les ressources externes du glTF. Le PLY doit contenir des faces. |
| Projet Atelier BIM (`.atelierbim`) | Directement. Restaure les fichiers source et le travail enregistré. |
| Paquet BIM (`.bim.json`) | Directement. Le paquet contient la géométrie et les propriétés du modèle. |

Voir le [guide DWG, SKP et GSM](cad/README.md) et le [guide du module Revit](revit/README.md).

Une sélection contient un modèle principal et jusqu’à 250 Mo de données. Les maillages sont limités à deux millions de triangles. Le glTF doit être décompressé avant l’import s’il utilise Draco, Meshopt ou KTX2.

## Enregistrer et reprendre le travail

Cliquez sur **Enregistrer** ou utilisez **⌘S** sur Mac et **Ctrl+S** sur Windows. Le navigateur télécharge un fichier `.atelierbim` contenant le modèle source, ses ressources associées et vos modifications. Ouvrez ce fichier dans Atelier BIM pour retrouver les propriétés, l’orientation, l’unité, la sélection, les éléments masqués et les réglages de la vue. Un projet de plan DWG conserve son zoom.

## Éditer et exporter

Dans **Projet**, vérifiez l’unité et les dimensions exportées. Pour OBJ et PLY, vous pouvez aussi choisir l’axe vertical. Dans **Objet**, modifiez les propriétés IFC de la pièce. **Produit** regroupe les caractéristiques, les liens, les matériaux, l’origine et les classifications. Les champs renseignés sont enregistrés dans le projet et exportés dans le jeu de propriétés IFC `AtelierBIM_FicheProduit`.

- **IFC4** produit un fichier BIM avec maillages, couleurs par objet et propriétés. Un IFC importé est réexporté sous forme de maillages, avec une structure spatiale simplifiée.
- **DWG et DXF** exportent les maillages 3D sous forme de faces. Pour un plan, **DWG** télécharge une copie du dessin source, **DXF** convertit le dessin et **SVG** exporte le tracé affiché.
- **FBX, GLB, glTF, OBJ + MTL, STL, PLY, 3MF, 3DS et DAE** exportent la géométrie triangulée. Le menu indique les formats adaptés aux scènes, au maillage et à la fabrication. L’OBJ et son MTL sont regroupés dans une archive.
- **SKP** est disponible sur Mac en double-cliquant sur `Ouvrir Atelier BIM.command` et un SDK SketchUp compatible déjà présent, par exemple celui de Cinema 4D.
- **BIM JSON** échange le maillage et les propriétés avec une autre session Atelier BIM. **RFA** exige un moteur de création natif sous licence. Le SDK BimRv est une solution d’écriture indépendante de Revit. [SDK BimRv](https://www.opendesign.com/products/bimrv) · [Conditions d’accès](https://www.opendesign.com/faq/question/bimrv-sdk-available-all-members)

Les exports de modèles incluent les objets masqués dans l’aperçu. Utilisez le projet `.atelierbim` pour conserver les ressources d’origine. Les formats d’échange ont chacun leur propre prise en charge des couleurs et des métadonnées.


## Recompiler

Avec Node.js et npm, exécutez depuis le dossier `Atelier-BIM` :

```sh
npm ci
npm run build
```

Cette commande construit la page autonome. Les licences des dépendances figurent dans `licences`. Le code source de la version de Web-IFC utilisée (MPL 2.0) est disponible dans le [dépôt Web-IFC](https://github.com/ThatOpen/engine_web-ifc/tree/1a424038654a968d3d0655f66e132553a916c1bc).

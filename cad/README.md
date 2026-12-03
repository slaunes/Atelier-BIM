# Ouvrir des formats CAO dans Atelier BIM

## Plans DWG 2D

Ouvrez le fichier `.dwg` dans Atelier BIM. La visionneuse affiche les contours de l’espace objet, notamment les lignes, polylignes, arcs, ellipses et splines, ainsi que les blocs qui les contiennent. Vous pouvez zoomer et enregistrer cet aperçu en SVG. La taille maximale est de 32 Mo. L’aperçu se limite à la géométrie des courbes de l’espace objet. Pour produire un fichier IFC ou une famille Revit, importez le modèle 3D correspondant.

L’aperçu du plan Boafocus a été vérifié dans Chrome hors ligne avec ses cinq courbes. Le lecteur de plans est compilé depuis une bibliothèque Rust. [Sources acadrust](https://github.com/hakanaktt/acadrust)

## Modèles DWG 3D qui contiennent des solides ACIS

Ouvrez le dessin dans un logiciel CAO doté d’un moteur ACIS. Dans AutoCAD, sélectionnez les solides et lancez **STLOUT** pour générer le maillage STL. Avec les versions qui exigent des coordonnées XYZ positives, déplacez une copie des solides avant l’export. Importez le STL dans Atelier BIM et vérifiez l’unité réelle de ses coordonnées dans **Projet**. L’export STL conserve les surfaces triangulées. [Documentation AutoCAD sur STLOUT](https://help.autodesk.com/cloudhelp/2021/ENU/AutoCAD-MAC-Core/files/GUID-5E9946B5-D769-4881-BC0F-21F54840683D.htm)

Le DWG 3D Boafocus contient onze solides ACIS. Les fichiers IFC ou OBJ du même dossier donnent directement accès à la géométrie.

## Modèles SketchUp SKP

Sur Mac, double-cliquez sur `Convertir-SKP.command` dans ce dossier. Choisissez le fichier SketchUp puis l’emplacement où enregistrer l’OBJ. Ouvrez cet OBJ dans Atelier BIM. Le convertisseur enregistre en mètres avec l’axe Y vertical. Il conserve les noms des groupes et les couleurs de faces. L’OBJ contient les faces visibles sur les balises actives.

Le convertisseur macOS inclut un exécutable universel Intel et Apple Silicon. Il utilise une installation locale du SDK Trimble SketchUp et détecte automatiquement le SDK de Cinema 4D dans `/Applications`. Le test Boafocus avec le SDK de Cinema 4D 2024 a produit onze groupes et 4 218 triangles sur Mac Intel. La compilation Apple Silicon est incluse. Pour choisir un SDK Trimble installé ailleurs, indiquez le chemin du framework, par exemple depuis le dossier `cad` :

```sh
ATELIER_SKETCHUP_SDK="/chemin/SketchUpAPI.framework" ./Convertir-SKP.command "/chemin/modele.skp" "/chemin/modele.obj"
```

Si le SDK signale une version SKP plus récente, utilisez un SDK compatible ou exportez le modèle depuis SketchUp Pro en OBJ avec **Y vertical** et **mètres**. Ouvrez l’OBJ, son fichier MTL et ses textures ensemble pour conserver l’apparence. [Export OBJ depuis SketchUp](https://help.sketchup.com/en/sketchup/exporting-obj-files) · [SDK Trimble](https://developer.trimble.com/docs/sketchup/tools/sdk)

## Objets de bibliothèque Archicad GSM

1. Dans un projet Archicad, ajoutez le fichier GSM à la bibliothèque embarquée à l’aide du **Gestionnaire de bibliothèque**.
2. Insérez une occurrence de l’objet avec l’outil **Objet**, puis affichez-la dans la fenêtre 3D.
3. Enregistrez l’objet au format **IFC** depuis la vue 3D, en choisissant un traducteur IFC adapté. Ouvrez l’IFC dans Atelier BIM pour afficher sa géométrie et éditer les propriétés.

Le calcul du modèle GSM et de ses paramètres GDL s’effectue dans Archicad. [Charger un objet de bibliothèque](https://help.graphisoft.com/AC/28/INT/_AC28_Help/020_Configuration/020_Configuration-44.htm) · [Exporter en IFC](https://help.graphisoft.com/AC/30/INT/Topics/121_IFC/121_IFC-4.html)

## Exporter en DWG ou DXF

Dans **Exporter**, choisissez **DWG** pour télécharger un fichier AutoCAD binaire créé localement. **DXF** produit le dessin ASCII d’échange. Pour un modèle 3D, les deux formats utilisent des faces triangulaires en mètres, avec un calque et une couleur par objet. Atelier BIM peut rouvrir ces faces 3D. Les solides ACIS et les propriétés BIM spécifiques restent du ressort des formats de CAO ou de l’IFC adaptés.

Pour un plan DWG d’origine, l’option DWG télécharge une copie complète du dessin. Le DXF est obtenu à partir du dessin CAO et le SVG à partir des courbes visibles dans l’aperçu. Le lecteur de plans et le module d’écriture DWG sont compilés depuis acadrust. [Sources acadrust 0.6.8](https://crates.io/crates/acadrust/0.6.8)

## Exporter en SKP sur Mac

1. Décompressez l’archive entière. Sur un Mac disposant d’un SDK SketchUp compatible, double-cliquez sur **Ouvrir Atelier BIM.command** à la racine du dossier.
2. Dans Atelier BIM, ouvrez le modèle 3D, choisissez **Exporter**, puis **SKP**. Votre navigateur télécharge directement le fichier SketchUp.
3. Fermez la fenêtre Terminal du lanceur après avoir éventuellement enregistré votre projet.

Le lanceur ouvre la page sur une adresse privée de bouclage de l’ordinateur. Il détecte le même SDK que le convertisseur d’importation SketchUp, notamment celui de Cinema 4D 2024. Le fichier SKP 2021 contient les groupes et leurs couleurs. Cette fonction nécessite le lanceur Mac et la bibliothèque SketchUp locale. Le mode HTML simple garde les autres exports disponibles. [SDK Trimble](https://developer.trimble.com/docs/sketchup/tools/sdk)

## Recompiler le module d’écriture DWG

Le binaire WebAssembly est fourni avec le projet. Pour le reconstruire depuis `src/cad/dwg-writer`, utilisez Rust 1.100, la cible `wasm32-unknown-unknown` et l’outil `wasm-bindgen` 0.2.130.

```sh
cargo build --locked --release --target wasm32-unknown-unknown
wasm-bindgen --target web --no-typescript --out-dir target/atelier-bindgen \
  target/wasm32-unknown-unknown/release/atelier_dwg_writer.wasm
cp target/atelier-bindgen/atelier_dwg_writer_bg.wasm atelier_dwg_writer.wasm
```

Les déclarations d’importation de `runtime.js` correspondent à cette ABI WebAssembly. `npm run build` intègre le binaire gzip dans la page HTML.

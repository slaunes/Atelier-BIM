# Créer une famille Revit avec Atelier BIM

L’application prépare un fichier `.bim.json`. Le module Atelier BIM ouvre ce fichier dans Revit et enregistre une famille `.rfa` avec la géométrie maillée et les métadonnées modifiables dans **Types de familles > Données d’identification**.

## Installer le module sur Windows

1. Décompressez le dossier Atelier BIM sur le poste Windows où Autodesk Revit 2025, 2026 ou 2027 est installé.
2. Fermez Revit, puis double-cliquez sur `Installer-Revit.cmd`. Le script installe le module pour la version la plus récente trouvée dans les dossiers Autodesk par défaut. Il s’installe pour votre compte Windows.
3. Ouvrez Revit. Le module **Atelier BIM - Créer une famille** est accessible dans **Compléments > Outils externes**. Si Revit affiche sa demande de confiance, sélectionnez **Charger une fois** pour utiliser le module pendant la session.

Pour choisir une autre version ou indiquer un dossier d’installation personnalisé, ouvrez une invite de commandes dans ce dossier et adaptez cet exemple.

```bat
Installer-Revit.cmd -Year 2026 -RevitDir "C:\Program Files\Autodesk\Revit 2026"
```

## Générer le fichier RFA

1. Depuis l’application Atelier BIM, exportez le **paquet Revit** (`.bim.json`) après avoir vérifié l’échelle et les métadonnées.
2. Lancez la commande du module dans Revit et sélectionnez le paquet.
3. Sélectionnez un gabarit de famille 3D (`.rft`), par exemple **Modèle générique métrique** (`Metric Generic Model.rft` en anglais). Revit reprend la catégorie et les réglages du gabarit. Les gabarits installés se trouvent généralement dans `C:\ProgramData\Autodesk\RVT 20XX\Family Templates`. [Aide Autodesk sur les gabarits](https://help.autodesk.com/view/RVT/2025/ENU/?caas=caas%2Fsfdcarticles%2Fsfdcarticles%2FHow-to-install-Revit-project-and-family-templates.html)
4. Choisissez où enregistrer le `.rfa`. Ouvrez-le dans l’éditeur de familles ou chargez-le dans un projet avec **Insérer > Charger la famille**.

Le module crée une famille avec des maillages `DirectShape`. Les dimensions sont conservées à partir des coordonnées en mètres du paquet. Les paramètres de famille sont des champs texte. La taille du maillage reste fixe quand ces paramètres changent. Les gabarits 2D et les catégories qui refusent `DirectShape` déclenchent un message invitant à choisir un gabarit compatible. [Guide Autodesk DirectShape](https://help.autodesk.com/cloudhelp/2025/ENU/Revit-API/files/Revit_API_Developers_Guide/Revit_Geometric_Elements/Revit_API_Revit_API_Developers_Guide_Revit_Geometric_Elements_DirectShape_html.html)

Les bibliothèques du module ont été compilées avec les références de l’API des trois versions. La génération et l’ouverture d’un `.rfa` restent à vérifier dans Revit sur Windows.

## Compiler depuis les sources

Les DLL d’Autodesk sont utilisées depuis l’installation locale. Pour compiler, installez le SDK .NET correspondant et exécutez la même commande avec `-FromSource`. Revit 2027, 2026.5 et 2025.5 utilisent .NET 10. Les versions 2025 et 2026 antérieures à la mise à jour `.5` utilisent .NET 8. Le paramètre `-DotNetMajor 8` ou `-DotNetMajor 10` permet de corriger la détection du script. [Versions de .NET selon Autodesk](https://help.autodesk.com/view/NAV/2026/ENU/?caas=caas%2Fsfdcarticles%2Fsfdcarticles%2FRevit--Requirements-for-products-affected-by-the-Microsoft--NET-10-transition.html)

```bat
Installer-Revit.cmd -Year 2027 -FromSource
```

Pour désinstaller le module, fermez Revit et retirez `AtelierBIM.addin` et le dossier `AtelierBIM` dans `%APPDATA%\Autodesk\Revit\Addins\20XX`.

## Ouvrir une famille RFA dans Atelier BIM

1. Installez ou mettez à jour le module sur Windows avec `Installer-Revit.cmd`.
2. Dans Revit, choisissez **Compléments > Outils externes > Atelier BIM - Exporter une famille**.
3. Sélectionnez votre `.rfa` et enregistrez un paquet `.bim.json`.
4. Ouvrez le paquet dans Atelier BIM pour voir la géométrie, modifier les métadonnées ou exporter le modèle en IFC.

Le paquet contient les surfaces 3D et les valeurs des paramètres du type de famille courant. Pour exporter un autre type, sélectionnez-le dans l’éditeur de familles avant de lancer la commande. Le module lit le fichier source et enregistre le résultat dans un nouveau fichier. Le module a été compilé avec les références de l’API Revit. La lecture d’une famille réelle reste à vérifier dans Revit sur Windows.

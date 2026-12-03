using System.Text.Json;
using Autodesk.Revit.Attributes;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;

namespace AtelierBim.Revit;

[Transaction(TransactionMode.Manual)]
public sealed class ImportFamily : IExternalCommand
{
    private const string Title = "Atelier BIM";

    public Result Execute(ExternalCommandData commandData, ref string message, ElementSet elements)
    {
        try
        {
            var packagePath = OpenLocalFile("Paquet Atelier BIM (*.bim.json)|*.bim.json", "Ouvrir le paquet Revit");
            if (packagePath is null)
                return Result.Cancelled;

            var package = BimPackage.Read(packagePath);
            var templatePath = OpenLocalFile("Gabarit de famille Revit (*.rft)|*.rft", "Choisir un gabarit de famille 3D");
            if (templatePath is null)
                return Result.Cancelled;

            var name = BimPackage.Label(package.Name, "Famille Atelier BIM");
            using var target = new FileSaveDialog("Famille Revit (*.rfa)|*.rfa")
            {
                Title = "Enregistrer la famille Revit",
                InitialFileName = SafeFileStem(name) + ".rfa"
            };
            var outputPath = SelectLocalFile(target);
            if (outputPath is null)
                return Result.Cancelled;
            if (!string.Equals(Path.GetExtension(outputPath), ".rfa", StringComparison.OrdinalIgnoreCase))
                outputPath += ".rfa";

            var overwrite = File.Exists(outputPath);
            if (overwrite && TaskDialog.Show(Title, $"Remplacer la famille existante « {Path.GetFileName(outputPath)} » ?",
                TaskDialogCommonButtons.Yes | TaskDialogCommonButtons.No, TaskDialogResult.No) != TaskDialogResult.Yes)
                return Result.Cancelled;

            var document = commandData.Application.Application.NewFamilyDocument(templatePath)
                ?? throw new InvalidOperationException("Revit ne peut pas créer de famille avec ce gabarit.");
            int adjustedParts;
            try
            {
                adjustedParts = WriteFamily(document, package, name);
                using var options = new SaveAsOptions { OverwriteExistingFile = overwrite, Compact = true, MaximumBackups = 1 };
                document.SaveAs(outputPath, options);
            }
            finally
            {
                document.Close(false);
            }

            var notice = $"Famille enregistrée\n{outputPath}";
            if (adjustedParts > 0)
                notice += $"\n\nRevit a ajusté ou écarté des faces invalides dans {adjustedParts} pièce(s). Vérifiez leur géométrie.";
            TaskDialog.Show(Title, notice);
            return Result.Succeeded;
        }
        catch (Exception error)
        {
            message = error.Message;
            return Result.Failed;
        }
    }

    private static string? OpenLocalFile(string filter, string title)
    {
        using var dialog = new FileOpenDialog(filter) { Title = title };
        return SelectLocalFile(dialog);
    }

    private static string? SelectLocalFile(FileDialog dialog)
    {
        if (dialog.Show() != ItemSelectionDialogResult.Confirmed)
            return null;
        var modelPath = dialog.GetSelectedModelPath();
        if (modelPath is null)
            return null;
        if (modelPath is not FilePath)
            throw new InvalidOperationException("Sélectionnez un fichier sur votre ordinateur ou un lecteur réseau.");
        return ModelPathUtils.ConvertModelPathToUserVisiblePath(modelPath);
    }

    private static int WriteFamily(Document document, BimPackage package, string name)
    {
        var category = document.OwnerFamily?.FamilyCategory;
        if (!document.IsFamilyDocument || !DirectShape.IsSupportedDocument(document) || category is null ||
            !DirectShape.IsValidCategoryId(category.Id, document))
        {
            throw new InvalidOperationException("Ce gabarit ne prend pas en charge les maillages 3D. Choisissez un gabarit Modèle générique.");
        }

        var parts = package.Parts!;
        using var transaction = new Transaction(document, "Importer le modèle Atelier BIM");
        if (transaction.Start() != TransactionStatus.Started)
            throw new InvalidOperationException("Revit ne peut pas commencer la création de la famille.");

        var adjustedParts = 0;
        var materials = new Dictionary<string, ElementId>();
        for (var index = 0; index < parts.Length; index++)
        {
            var part = parts[index];
            var label = BimPackage.Label(part.Name, $"Pièce {index + 1}");
            var material = MaterialId(document, part.Color, materials);
            var (geometry, adjusted) = BuildGeometry(part, label, material);
            var shape = DirectShape.CreateElement(document, category.Id);
            shape.ApplicationId = "AtelierBim.Revit";
            shape.ApplicationDataId = $"{index + 1} {label}";
            try
            {
                shape.SetName(CleanName(label, $"Pièce {index + 1}", 120));
                shape.SetShape(geometry);
            }
            finally
            {
                foreach (var item in geometry)
                    item.Dispose();
            }
            if (adjusted)
                adjustedParts++;
        }

        WriteParameters(document.FamilyManager, package, name, parts);
        if (transaction.Commit() != TransactionStatus.Committed)
            throw new InvalidOperationException("Revit n’a pas validé la création de la famille.");
        return adjustedParts;
    }

    private static (IList<GeometryObject> Geometry, bool Adjusted) BuildGeometry(PackagePart part, string label, ElementId material)
    {
        var positions = part.Positions;
        var vertices = new XYZ[positions.Length / 3];
        for (var i = 0; i < vertices.Length; i++)
        {
            var offset = i * 3;
            const double metersPerFoot = 0.3048;
            vertices[i] = new XYZ(positions[offset] / metersPerFoot, positions[offset + 1] / metersPerFoot, positions[offset + 2] / metersPerFoot);
            if (!XYZ.IsWithinLengthLimits(vertices[i]))
            {
                throw new InvalidDataException($"« {label} » dépasse les limites de coordonnées de Revit. Vérifiez les unités et l’origine.");
            }
        }

        using var builder = new TessellatedShapeBuilder
        {
            Target = TessellatedShapeBuilderTarget.Mesh,
            Fallback = TessellatedShapeBuilderFallback.Salvage
        };
        builder.OpenConnectedFaceSet(false);
        var verticesOfFace = new XYZ[3];
        var accepted = 0;
        for (var i = 0; i < part.Indices.Length; i += 3)
        {
            verticesOfFace[0] = vertices[part.Indices[i]];
            verticesOfFace[1] = vertices[part.Indices[i + 1]];
            verticesOfFace[2] = vertices[part.Indices[i + 2]];
            using var face = new TessellatedFace(verticesOfFace, material);
            if (builder.DoesFaceHaveEnoughLoopsAndVertices(face))
            {
                builder.AddFace(face);
                accepted++;
            }
        }
        if (accepted == 0)
            throw new InvalidDataException($"« {label} » ne contient aucune face exploitable par Revit.");

        builder.CloseConnectedFaceSet();
        builder.Build();
        using var result = builder.GetBuildResult();
        var geometry = result.GetGeometricalObjects();
        if (geometry.Count == 0)
            throw new InvalidDataException($"Revit ne peut pas créer la géométrie de « {label} ».");
        return (geometry, accepted != part.Indices.Length / 3 || result.HasInvalidData);
    }

    private static ElementId MaterialId(Document document, double[]? color, Dictionary<string, ElementId> materials)
    {
        if (color is null)
            return ElementId.InvalidElementId;

        var r = (byte)Math.Round(color[0] * 255);
        var g = (byte)Math.Round(color[1] * 255);
        var b = (byte)Math.Round(color[2] * 255);
        var code = $"{r:X2}{g:X2}{b:X2}";
        if (materials.TryGetValue(code, out var existing))
            return existing;
        var id = Material.Create(document, $"Atelier BIM {code} {Guid.NewGuid():N}"[..30]);
        ((Material)document.GetElement(id)).Color = new Color(r, g, b);
        materials.Add(code, id);
        return id;
    }

    private static void WriteParameters(FamilyManager manager, BimPackage package, string name, PackagePart[] parts)
    {
        var familyTypeName = CleanName(name, "Type Atelier BIM", 120);
        var matchingType = manager.Types.Cast<FamilyType>()
            .FirstOrDefault(type => string.Equals(type.Name, familyTypeName, StringComparison.OrdinalIgnoreCase));
        manager.CurrentType = matchingType ?? manager.NewType(familyTypeName);
        var usedNames = new HashSet<string>(manager.GetParameters().Select(parameter => parameter.Definition.Name), StringComparer.OrdinalIgnoreCase);
        SetParameter(manager, usedNames, "Atelier BIM - Nom", name);
        WriteProperties(manager, usedNames, "Atelier BIM - ", package.Metadata);
        for (var index = 0; index < parts.Length; index++)
        {
            var part = parts[index];
            var prefix = $"Pièce {index + 1} - ";
            SetParameter(manager, usedNames, prefix + "Nom", BimPackage.Label(part.Name, $"Pièce {index + 1}"));
            if (!string.IsNullOrWhiteSpace(part.IfcClass))
                SetParameter(manager, usedNames, prefix + "Classe IFC", part.IfcClass);
            WriteProperties(manager, usedNames, prefix, part.Properties);
        }
    }

    private static void WriteProperties(FamilyManager manager, HashSet<string> usedNames, string prefix,
        Dictionary<string, JsonElement>? properties)
    {
        if (properties is null)
            return;
        foreach (var (key, value) in properties)
        {
            var text = value.ValueKind switch
            {
                JsonValueKind.Null => "",
                JsonValueKind.String => value.GetString() ?? "",
                _ => value.GetRawText()
            };
            SetParameter(manager, usedNames, prefix + key, text);
        }
    }

    private static void SetParameter(FamilyManager manager, HashSet<string> usedNames, string label, string value)
    {
        var normalized = CleanName(label, "Atelier BIM - Propriété", 95);
        var name = normalized;
        for (var index = 2; !usedNames.Add(name); index++)
            name = $"{normalized} ({index})";
        var spec = value.Contains('\n') || value.Contains('\r') ? SpecTypeId.String.MultilineText : SpecTypeId.String.Text;
        var parameter = manager.AddParameter(name, GroupTypeId.IdentityData, spec, false);
        if (value.Length > 0)
            manager.Set(parameter, value);
        if (label != name)
            manager.SetDescription(parameter, label);
    }

    private static string SafeFileStem(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var stem = new string(name.Select(character => invalid.Contains(character) ? '_' : character).Take(120).ToArray()).Trim(' ', '.');
        return stem.Length > 0 ? stem : "Famille Atelier BIM";
    }

    private static string CleanName(string name, string fallback, int maxLength)
    {
        var sanitized = new string(name.Select(character => char.IsLetterOrDigit(character) || character is ' ' or '-' or '_'
            ? character : ' ').Take(maxLength).ToArray()).Trim();
        return sanitized.Length > 0 && NamingUtils.IsValidName(sanitized) ? sanitized : fallback;
    }
}

public sealed class ImportAvailability : IExternalCommandAvailability
{
    public bool IsCommandAvailable(UIApplication applicationData, CategorySet selectedCategories) => true;
}

using System.Globalization;
using System.Text.Json;
using Autodesk.Revit.Attributes;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;

namespace AtelierBim.Revit;

[Transaction(TransactionMode.ReadOnly)]
public sealed class ExportFamily : IExternalCommand
{
    private const int MaxTriangles = 2_000_000;
    private const double MetresPerFoot = 0.3048;

    public Result Execute(ExternalCommandData commandData, ref string message, ElementSet elements)
    {
        var ui = commandData.Application;
        Document? ownedDocument = null;
        try
        {
            using var picker = new FileOpenDialog("Famille Revit (*.rfa)|*.rfa")
            {
                Title = "Ouvrir la famille à exporter"
            };
            var sourcePath = SelectLocalPath(picker);
            if (sourcePath is null)
                return Result.Cancelled;

            var openDocument = ui.Application.Documents.Cast<Document>()
                .FirstOrDefault(document => string.Equals(document.PathName, sourcePath, StringComparison.OrdinalIgnoreCase));
            if (openDocument is null)
                ownedDocument = ui.Application.OpenDocumentFile(sourcePath);

            var document = openDocument ?? ownedDocument;
            if (document?.IsFamilyDocument != true)
                throw new InvalidDataException("Choisissez une famille Revit au format RFA.");

            var familyName = Path.GetFileNameWithoutExtension(sourcePath);
            var parts = ReadParts(document);
            if (parts.Count == 0)
                throw new InvalidDataException("Cette famille ne contient aucune surface 3D visible dans le type courant.");

            using var target = new FileSaveDialog("Paquet Atelier BIM (*.bim.json)|*.bim.json")
            {
                Title = "Enregistrer le paquet Atelier BIM",
                InitialFileName = familyName + ".bim.json"
            };
            var outputPath = SelectLocalPath(target);
            if (outputPath is null)
                return Result.Cancelled;
            if (!outputPath.EndsWith(".bim.json", StringComparison.OrdinalIgnoreCase))
                outputPath += ".bim.json";

            var overwrite = File.Exists(outputPath);
            if (overwrite && TaskDialog.Show("Atelier BIM", $"Remplacer « {Path.GetFileName(outputPath)} » ?",
                TaskDialogCommonButtons.Yes | TaskDialogCommonButtons.No, TaskDialogResult.No) != TaskDialogResult.Yes)
                return Result.Cancelled;

            var temporaryFile = Path.Combine(Path.GetDirectoryName(outputPath)!, "." + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (var stream = File.Create(temporaryFile))
                {
                    var metadata = new Dictionary<string, string>
                    {
                        ["Type Revit"] = document.FamilyManager.CurrentType?.Name ?? familyName,
                        ["Catégorie Revit"] = document.OwnerFamily.FamilyCategory?.Name ?? ""
                    };
                    JsonSerializer.Serialize(stream, new { version = 1, name = familyName, sourceFormat = "RFA", metadata, parts },
                        new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
                }
                File.Move(temporaryFile, outputPath, overwrite);
            }
            finally
            {
                File.Delete(temporaryFile);
            }

            TaskDialog.Show("Atelier BIM", $"Paquet enregistré à ouvrir dans Atelier BIM\n{outputPath}");
            return Result.Succeeded;
        }
        catch (Exception error)
        {
            message = error.Message;
            return Result.Failed;
        }
        finally
        {
            ownedDocument?.Close(false);
        }
    }

    private static string? SelectLocalPath(FileDialog dialog)
    {
        if (dialog.Show() != ItemSelectionDialogResult.Confirmed)
            return null;
        var path = dialog.GetSelectedModelPath();
        if (path is not FilePath)
            throw new InvalidOperationException("Sélectionnez un fichier sur votre ordinateur ou un lecteur réseau.");
        return ModelPathUtils.ConvertModelPathToUserVisiblePath(path);
    }

    private static List<ExportPart> ReadParts(Document document)
    {
        var familyProperties = FamilyProperties(document.FamilyManager);
        using var options = new Options { DetailLevel = ViewDetailLevel.Fine, IncludeNonVisibleObjects = false };
        using var collector = new FilteredElementCollector(document);
        var parts = new List<ExportPart>();
        var triangleCount = 0;
        foreach (var element in collector.WhereElementIsNotElementType())
        {
            if (element.ViewSpecific || element.Category?.CategoryType != CategoryType.Model ||
                (element is FamilyInstance instance && instance.SuperComponent is not null))
                continue;

            var geometry = element.get_Geometry(options);
            if (geometry is null)
                continue;

            var part = new ExportPart(element.Name, new Dictionary<string, string>(familyProperties, StringComparer.OrdinalIgnoreCase));
            AppendGeometry(document, geometry, part, ref triangleCount);
            if (part.Indices.Count > 0)
                parts.Add(part);
        }
        return parts;
    }

    private static Dictionary<string, string> FamilyProperties(FamilyManager manager)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var current = manager.CurrentType;
        if (current is null)
            return values;

        var aliases = new Dictionary<ElementId, string>();
        foreach (var (builtIn, name) in new[]
        {
            (BuiltInParameter.ALL_MODEL_MANUFACTURER, "Fabricant"),
            (BuiltInParameter.ALL_MODEL_MODEL, "Référence"),
            (BuiltInParameter.ALL_MODEL_DESCRIPTION, "Description")
        })
        {
            if (manager.get_Parameter(builtIn) is { } parameter)
                aliases[parameter.Id] = name;
        }

        foreach (var parameter in manager.GetParameters())
        {
            if (!current.HasValue(parameter))
                continue;
            var value = parameter.StorageType switch
            {
                StorageType.String => current.AsString(parameter),
                StorageType.Integer => current.AsValueString(parameter) ?? current.AsInteger(parameter)?.ToString(CultureInfo.InvariantCulture),
                StorageType.Double => current.AsValueString(parameter) ?? current.AsDouble(parameter)?.ToString("G", CultureInfo.InvariantCulture),
                _ => null
            };
            if (!string.IsNullOrWhiteSpace(value))
                values[aliases.GetValueOrDefault(parameter.Id, parameter.Definition.Name)] = value;
        }
        return values;
    }

    private static void AppendGeometry(Document document, GeometryElement geometry, ExportPart part, ref int triangleCount)
    {
        foreach (var item in geometry)
        {
            switch (item)
            {
                case Solid solid when solid.Faces.Size > 0:
                    foreach (Face face in solid.Faces)
                    {
                        using var mesh = face.Triangulate();
                        AppendMesh(document, mesh, face.MaterialElementId, part, ref triangleCount);
                    }
                    break;
                case Mesh mesh:
                    AppendMesh(document, mesh, mesh.MaterialElementId, part, ref triangleCount);
                    break;
                case GeometryInstance instance:
                    using (var nested = instance.GetInstanceGeometry())
                        AppendGeometry(document, nested, part, ref triangleCount);
                    break;
            }
        }
    }

    private static void AppendMesh(Document document, Mesh mesh, ElementId materialId, ExportPart part, ref int triangleCount)
    {
        if (mesh.NumTriangles == 0)
            return;
        triangleCount += mesh.NumTriangles;
        if (triangleCount > MaxTriangles)
            throw new InvalidDataException("La famille dépasse la limite de 2 millions de triangles.");

        var offset = part.Positions.Count / 3;
        foreach (var vertex in mesh.Vertices)
        {
            part.Positions.Add(vertex.X * MetresPerFoot);
            part.Positions.Add(vertex.Y * MetresPerFoot);
            part.Positions.Add(vertex.Z * MetresPerFoot);
        }
        for (var index = 0; index < mesh.NumTriangles; index++)
        {
            var triangle = mesh.get_Triangle(index);
            for (var corner = 0; corner < 3; corner++)
                part.Indices.Add(offset + (int)triangle.get_Index(corner));
        }

        if (part.Color is null && document.GetElement(materialId) is Material material && material.Color is { IsValid: true } color)
            part.Color = [color.Red / 255.0, color.Green / 255.0, color.Blue / 255.0];
    }

    private sealed record ExportPart(string Name, Dictionary<string, string> Properties)
    {
        public List<double> Positions { get; } = [];
        public List<int> Indices { get; } = [];
        public double[]? Color { get; set; }
    }
}

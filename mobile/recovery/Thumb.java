import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import javax.imageio.ImageIO;

// Decode just one bounded raster and re-encode pixels without metadata.
public final class Thumb {
    public static void main(String[] args) throws Exception {
        ImageIO.setUseCache(false);
        try (var files=Files.list(Path.of(args[0]))) {
            for (Path file:files.filter(f->f.getFileName().toString().matches("image[0-9]+\\.bin")).limit(256).toList()) {
                try (var stream=ImageIO.createImageInputStream(file.toFile())) {
                    var codecs=ImageIO.getImageReaders(stream);
                    if (!codecs.hasNext()) continue;
                    var codec=codecs.next();
                    try {
                        codec.setInput(stream,true,true);
                        int w=codec.getWidth(0), h=codec.getHeight(0);
                        if (w<1 || h<1 || w>4096 || h>4096 || w*(long)h>4000000) continue;
                        var image=codec.read(0);
                        double ratio=Math.min(1,144.0/Math.max(w,h));
                        var tile=new BufferedImage(Math.max(1,(int)(ratio*w)),Math.max(1,(int)(ratio*h)),BufferedImage.TYPE_INT_ARGB);
                        Graphics2D g=tile.createGraphics();
                        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                        g.drawImage(image,0,0,tile.getWidth(),tile.getHeight(),null);
                        g.dispose();
                        ImageIO.write(tile,"png",new File(file.toString()+".png"));
                    } finally {codec.dispose();}
                } catch (IOException | RuntimeException ignored) {}
            }
        }
    }
}
